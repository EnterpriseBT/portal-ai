/**
 * End-to-end paginated integration test for the REST API connector.
 *
 * Drives the full phase-3 pipeline:
 *   1. seed org + user + rest-api definition + instance
 *   2. POST a `cursor`-paginated endpoint (recordsPath: "items",
 *      cursorResponsePath: "meta.next") via the slice-4 route
 *   3. stub globalThis.fetch with a programmable sequence:
 *        - page 1 → 200 + 2 records + meta.next="c2"
 *        - page 2 first try → 429 with Retry-After: 0 (withRetry retries)
 *        - page 2 retry → 200 + 2 records + meta.next=null (terminates)
 *   4. call restApiAdapter.syncInstance directly
 *   5. assert 4 records inserted; counts = {created:4, updated:0,
 *      unchanged:0, deleted:0}; second request URL carries ?cursor=c2
 *   6. re-sync with one record removed → assert deleted: 1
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
import * as schema from "../../../db/schema/index.js";
import {
  generateId,
  seedUserAndOrg,
  teardownOrg,
} from "../utils/application.util.js";

const AUTH0_ID = "auth0|ci-test-rest-api-paginated";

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
const { restApiAdapter } =
  await import("../../../adapters/rest-api/rest-api.adapter.js");

let connection!: ReturnType<typeof postgres>;
let db!: ReturnType<typeof drizzle>;
let orgId: string;
let userId: string;
let connDefId: string;
let instanceId: string;
let originalFetch: typeof globalThis.fetch;

beforeEach(async () => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL not set");
  connection = postgres(process.env.DATABASE_URL, { max: 1 });
  db = drizzle(connection, { schema });

  await teardownOrg(db);
  const seed = await seedUserAndOrg(db, AUTH0_ID);
  orgId = seed.organizationId;
  userId = seed.userId;

  connDefId = generateId();
  await db.insert(schema.connectorDefinitions).values({
    id: connDefId,
    slug: "rest-api",
    display: "REST API",
    category: "api",
    authType: "none",
    configSchema: null,
    capabilityFlags: { sync: true, read: true },
    isActive: true,
    version: "0.1.0",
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
    name: "Test paginated REST API",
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
});

afterEach(async () => {
  globalThis.fetch = originalFetch;
  await connection.end();
});

function jsonResponse(
  body: unknown,
  init: { status?: number; headers?: Record<string, string> } = {}
): Response {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
  });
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

describe("REST API connector — paginated cursor sync", () => {
  it("walks two pages, retries through a 429, and reaps removed records on resync", async () => {
    // ── Step 1: POST a cursor-paginated endpoint via the route ──────
    const created = await request(app)
      .post(`/api/connector-instances/${instanceId}/api-endpoints`)
      .send({
        key: "items",
        label: "Items",
        config: {
          path: "/items",
          method: "GET",
          recordsPath: "items",
          idField: "id",
          pagination: {
            strategy: "cursor",
            cursorParam: "cursor",
            cursorPlacement: "query",
            cursorResponsePath: "meta.next",
          },
        },
      })
      .expect(201);
    const entityId: string = created.body.payload.entity.id;

    // ── Step 2: stub fetch — 3 responses for the 2-page sync ────────
    //  page 1 → ok with cursor "c2"
    //  page 2 first attempt → 429 with Retry-After: 0 (withRetry kicks in)
    //  page 2 retry → ok with cursor null (terminates)
    const fetchMock = jest
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          items: [{ id: "a" }, { id: "b" }],
          meta: { next: "c2" },
        })
      )
      .mockResolvedValueOnce(
        jsonResponse(
          { error: "rate limited" },
          { status: 429, headers: { "retry-after": "0" } }
        )
      )
      .mockResolvedValueOnce(
        jsonResponse({
          items: [{ id: "c" }, { id: "d" }],
          meta: { next: null },
        })
      );
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;

    // ── Step 3: run the sync ────────────────────────────────────────
    const instance = await loadInstance();
    const result = await restApiAdapter.syncInstance!(
      instance as never,
      userId
    );

    // ── Step 4: 3 HTTP calls, all 4 records persisted ───────────────
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(result.recordCounts).toEqual({
      created: 4,
      updated: 0,
      unchanged: 0,
      deleted: 0,
      repeated: 0,
    });

    // Page 1 carries no cursor.
    const u1 = new URL(fetchMock.mock.calls[0]![0] as string);
    expect(u1.searchParams.get("cursor")).toBeNull();
    // Page 2 (and its retry) carry ?cursor=c2 from the page-1 response.
    const u2 = new URL(fetchMock.mock.calls[1]![0] as string);
    expect(u2.searchParams.get("cursor")).toBe("c2");
    const u2Retry = new URL(fetchMock.mock.calls[2]![0] as string);
    expect(u2Retry.searchParams.get("cursor")).toBe("c2");

    // Records in DB.
    const after1 = await activeRecords(entityId);
    expect(after1.map((r) => r.sourceId).sort()).toEqual(["a", "b", "c", "d"]);
    expect(after1.every((r) => r.origin === "sync")).toBe(true);

    // ── Step 5: resync with "c" removed — watermark reap fires once ─
    const fetchMock2 = jest
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          items: [{ id: "a" }, { id: "b" }],
          meta: { next: "c2" },
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          items: [{ id: "d" }],
          meta: { next: null },
        })
      );
    globalThis.fetch = fetchMock2 as unknown as typeof globalThis.fetch;

    const instance2 = await loadInstance();
    const result2 = await restApiAdapter.syncInstance!(
      instance2 as never,
      userId
    );

    expect(result2.recordCounts.deleted).toBe(1);
    expect(result2.recordCounts.unchanged).toBe(3);

    const after2 = await activeRecords(entityId);
    expect(after2.map((r) => r.sourceId).sort()).toEqual(["a", "b", "d"]);

    // The instance's lastSyncAt advanced.
    const finalInstance = await loadInstance();
    expect(finalInstance.lastSyncAt).not.toBeNull();
    expect(finalInstance.lastErrorMessage).toBeNull();
  });
});

// #1310: with no Retry-After the upstream gave no time to wait for, so the
// sync stops on that page's first 429 instead of spending more requests
// inside the window.
describe("REST API connector — a 429 with no Retry-After (#1310)", () => {
  it("fails the sync on the first 429, without retrying the page", async () => {
    const created = await request(app)
      .post(`/api/connector-instances/${instanceId}/api-endpoints`)
      .send({
        key: "items",
        label: "Items",
        config: {
          path: "/items",
          method: "GET",
          recordsPath: "items",
          idField: "id",
          pagination: {
            strategy: "cursor",
            cursorParam: "cursor",
            cursorPlacement: "query",
            cursorResponsePath: "meta.next",
          },
        },
      })
      .expect(201);
    const entityId: string = created.body.payload.entity.id;

    const fetchMock = jest
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          items: [{ id: "a" }, { id: "b" }],
          meta: { next: "c2" },
        })
      )
      .mockResolvedValue(
        jsonResponse({ error: "rate limited" }, { status: 429 })
      );
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;

    const err = await restApiAdapter.syncInstance!(
      (await loadInstance()) as never,
      userId
    ).then(
      () => undefined,
      (e: unknown) => e
    );

    // Find the rate limit wherever the adapter wrapped it.
    let cursor: unknown = err;
    let code: unknown;
    for (let d = 0; d < 6 && cursor; d++) {
      code = (cursor as { code?: unknown }).code;
      if (code === "REST_API_RATE_LIMITED") break;
      cursor = (cursor as { cause?: unknown }).cause;
    }
    expect(code).toBe("REST_API_RATE_LIMITED");
    expect(
      (cursor as { details?: Record<string, unknown> }).details
    ).not.toHaveProperty("upstreamRetryAfterMs");

    // Page 1, then page 2 once: no retry inside the window.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // A failed sync reaps nothing; this first sync had nothing to keep.
    expect(await activeRecords(entityId)).toEqual([]);
  });
});

// #1308: a page past the first write batch (1,000 rows) repeats ids the run
// already wrote. They count as repeated, not updated, and the last row wins.
describe("REST API connector — ids repeated within a sync (#1308)", () => {
  function repeatingUpstream(late: string, lateR1 = "early") {
    const fetchMock = jest.fn<typeof fetch>(async (input) => {
      const cursor = new URL(String(input)).searchParams.get("cursor");
      if (!cursor) {
        const items = Array.from({ length: 1_000 }, (_, i) => ({
          id: `r${i}`,
          v: "early",
        }));
        return jsonResponse({ items, meta: { next: "p2" } });
      }
      return jsonResponse({
        items: [
          { id: "r0", v: late },
          { id: "r1", v: lateR1 },
        ],
        meta: { next: null },
      });
    });
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
  }

  it("counts repeats across write batches and keeps the last row", async () => {
    const created = await request(app)
      .post(`/api/connector-instances/${instanceId}/api-endpoints`)
      .send({
        key: "items",
        label: "Items",
        config: {
          path: "/items",
          method: "GET",
          recordsPath: "items",
          idField: "id",
          pagination: {
            strategy: "cursor",
            cursorParam: "cursor",
            cursorPlacement: "query",
            cursorResponsePath: "meta.next",
          },
        },
      })
      .expect(201);
    const entityId: string = created.body.payload.entity.id;

    repeatingUpstream("late");
    const first = await restApiAdapter.syncInstance!(
      (await loadInstance()) as never,
      userId
    );

    expect(first.recordCounts).toEqual({
      created: 1_000,
      updated: 0,
      unchanged: 0,
      deleted: 0,
      repeated: 2,
    });
    expect(first.repeatedSourceIds).toEqual([
      {
        connectorEntityId: entityId,
        entityLabel: "Items",
        idField: "id",
        repeated: 2,
        fetched: 1_002,
      },
    ]);
    const rows = await activeRecords(entityId);
    expect(rows).toHaveLength(1_000);
    expect(rows.find((r) => r.sourceId === "r0")?.data).toMatchObject({
      v: "late",
    });

    // A second run of the same data: its repeats are its own, never the
    // first run's rows.
    const second = await restApiAdapter.syncInstance!(
      (await loadInstance()) as never,
      userId
    );
    expect(second.recordCounts).toEqual({
      created: 0,
      // r0 arrives "early" in page 1 against the stored "late".
      updated: 1,
      unchanged: 999,
      deleted: 0,
      repeated: 2,
    });
    expect(await activeRecords(entityId)).toHaveLength(1_000);

    // A third run where page 2 changes r1, which page 1 left unchanged: the
    // stored record changed, so it counts as updated, not unchanged.
    repeatingUpstream("late", "changed");
    const third = await restApiAdapter.syncInstance!(
      (await loadInstance()) as never,
      userId
    );
    expect(third.recordCounts).toEqual({
      created: 0,
      updated: 2,
      unchanged: 998,
      deleted: 0,
      repeated: 2,
    });
    expect(
      (await activeRecords(entityId)).find((r) => r.sourceId === "r1")?.data
    ).toMatchObject({ v: "changed" });
  });
});

describe("REST API connector — pagination limits (#1164)", () => {
  /** A cursor upstream: `pages` pages of `size` records, cursor `p<n>`. */
  function cursorUpstream(pages: number, size: number) {
    const fetchMock = jest.fn<typeof fetch>(async (input) => {
      const cursor = new URL(String(input)).searchParams.get("cursor");
      const n = cursor ? Number(cursor.slice(1)) : 1;
      const items = Array.from({ length: size }, (_, i) => ({
        id: `r${(n - 1) * size + i}`,
      }));
      return jsonResponse({
        items,
        meta: { next: n < pages ? `p${n + 1}` : null },
      });
    });
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
    return fetchMock;
  }

  async function createEndpoint(limits: Record<string, number> = {}) {
    const created = await request(app)
      .post(`/api/connector-instances/${instanceId}/api-endpoints`)
      .send({
        key: "items",
        label: "Items",
        config: {
          path: "/items",
          method: "GET",
          recordsPath: "items",
          idField: "id",
          pagination: {
            strategy: "cursor",
            cursorParam: "cursor",
            cursorPlacement: "query",
            cursorResponsePath: "meta.next",
            ...limits,
          },
        },
      })
      .expect(201);
    return created.body.payload.entity.id as string;
  }

  async function setLimits(entityId: string, limits: Record<string, number>) {
    await request(app)
      .patch(`/api/connector-instances/${instanceId}/api-endpoints/${entityId}`)
      .send({
        config: {
          pagination: {
            strategy: "cursor",
            cursorParam: "cursor",
            cursorPlacement: "query",
            cursorResponsePath: "meta.next",
            ...limits,
          },
        },
      })
      .expect(200);
  }

  const sync = async () =>
    restApiAdapter.syncInstance!((await loadInstance()) as never, userId);

  it("max pages 3 of 10 imports 3 pages, succeeds, and records the truncation on the instance", async () => {
    const entityId = await createEndpoint({ maxPages: 3 });
    const fetchMock = cursorUpstream(10, 10);

    const result = await sync();

    // Three pages, then a peek at the fourth to confirm there was more.
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(await activeRecords(entityId)).toHaveLength(30);
    const truncation = {
      connectorEntityId: entityId,
      entityLabel: "Items",
      limit: "maxPages",
      value: 3,
      pagesFetched: 3,
      recordsImported: 30,
    };
    expect(result.truncated).toEqual([truncation]);
    const instance = await loadInstance();
    expect(instance.lastSyncTruncation).toEqual([truncation]);
    expect(instance.lastErrorMessage).toBeNull();

    // The connector page reads it from the instance GET.
    const get = await request(app)
      .get(`/api/connector-instances/${instanceId}`)
      .expect(200);
    expect(get.body.payload.connectorInstance.lastSyncTruncation).toEqual([
      truncation,
    ]);
  });

  it("a truncated re-sync keeps the records past the limit from an earlier full sync", async () => {
    const entityId = await createEndpoint();
    cursorUpstream(10, 10);
    await sync();
    expect(await activeRecords(entityId)).toHaveLength(100);

    await setLimits(entityId, { maxPages: 3 });
    cursorUpstream(10, 10);
    const result = await sync();

    expect(result.recordCounts.deleted).toBe(0);
    expect(await activeRecords(entityId)).toHaveLength(100);
  });

  it("max records 250 at page size 100 imports exactly 250", async () => {
    const entityId = await createEndpoint({ maxRecords: 250 });
    cursorUpstream(10, 100);

    const result = await sync();

    expect(await activeRecords(entityId)).toHaveLength(250);
    expect(result.truncated?.[0]).toMatchObject({
      limit: "maxRecords",
      value: 250,
      pagesFetched: 3,
      recordsImported: 250,
    });
  });

  it("max records past the platform page limit imports partially instead of failing (#1309)", async () => {
    const entityId = await createEndpoint({ maxRecords: 50_000 });
    // 3 records a page never ends; 1,000 pages hold 3,000, short of 50,000.
    const fetchMock = cursorUpstream(Number.MAX_SAFE_INTEGER, 3);

    const result = await sync();

    // 1,000 pages, then a peek at the next to confirm there was more.
    expect(fetchMock).toHaveBeenCalledTimes(1001);
    // Every fetched record, the last partly filled write batch included.
    expect(await activeRecords(entityId)).toHaveLength(3000);
    const truncation = {
      connectorEntityId: entityId,
      entityLabel: "Items",
      limit: "platformPages",
      value: 1000,
      pagesFetched: 1000,
      recordsImported: 3000,
    };
    expect(result.truncated).toEqual([truncation]);
    const instance = await loadInstance();
    expect(instance.lastSyncTruncation).toEqual([truncation]);
    expect(instance.lastErrorMessage).toBeNull();
  }, 60_000);

  it("the platform page limit still fails a sync with no user limit (#1309)", async () => {
    await createEndpoint();
    cursorUpstream(Number.MAX_SAFE_INTEGER, 1);

    await expect(sync()).rejects.toMatchObject({
      code: "REST_API_PAGINATION_EXCEEDED",
    });
  }, 60_000);

  it("an upstream that ends at the limit isn't truncated, and clears an earlier truncation", async () => {
    const entityId = await createEndpoint({ maxPages: 3 });
    cursorUpstream(10, 10);
    await sync();
    expect((await loadInstance()).lastSyncTruncation).not.toBeNull();

    cursorUpstream(3, 10);
    const result = await sync();

    expect(result.truncated).toBeUndefined();
    expect((await loadInstance()).lastSyncTruncation).toBeNull();
    expect(await activeRecords(entityId)).toHaveLength(30);
  });

  it("a keyless endpoint's truncated syncs don't pile up copies (code review)", async () => {
    const created = await request(app)
      .post(`/api/connector-instances/${instanceId}/api-endpoints`)
      .send({
        key: "keyless",
        label: "Keyless",
        config: {
          path: "/items",
          method: "GET",
          recordsPath: "items",
          idField: null,
          pagination: {
            strategy: "cursor",
            cursorParam: "cursor",
            cursorPlacement: "query",
            cursorResponsePath: "meta.next",
            maxPages: 2,
          },
        },
      })
      .expect(201);
    const entityId = created.body.payload.entity.id as string;

    cursorUpstream(10, 5);
    await sync();
    cursorUpstream(10, 5);
    const second = await sync();

    expect(second.truncated).toHaveLength(1);
    expect(second.recordCounts.deleted).toBe(10);
    expect(await activeRecords(entityId)).toHaveLength(10);
  });

  it("a repeated cursor fails with its own code and deletes nothing", async () => {
    const entityId = await createEndpoint();
    cursorUpstream(2, 5);
    await sync();
    expect(await activeRecords(entityId)).toHaveLength(10);

    globalThis.fetch = jest.fn<typeof fetch>(async () =>
      jsonResponse({ items: [{ id: "r0" }], meta: { next: "same" } })
    ) as unknown as typeof globalThis.fetch;

    await expect(sync()).rejects.toMatchObject({
      code: "REST_API_PAGINATION_CURSOR_REPEATED",
    });
    expect(await activeRecords(entityId)).toHaveLength(10);
  });
});
