import {
  jest,
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
} from "@jest/globals";

import { ApiCode } from "../../../constants/api-codes.constants.js";
import type { SyncProgressUpdate } from "../../../adapters/adapter.interface.js";
import type { PermissionSet } from "../../../services/permission-set.js";

/** A caller who reads every column definition. */
const ALL_PERMISSIONS = { can: () => true } as unknown as PermissionSet;

// ── DbService mock ───────────────────────────────────────────────────

type EndpointFixture = {
  entity: {
    id: string;
    key: string;
    label: string;
    connectorInstanceId?: string;
  };
  config: {
    path: string;
    method: "GET" | "POST";
    recordsPath: string;
    transform?: string | null;
    idField: string | null;
    headers?: Record<string, string> | null;
    queryParams?: Record<string, string> | null;
    bodyTemplate?: string | null;
    pagination: string;
    paginationConfig?: Record<string, unknown> | null;
    totalCount?: {
      queryParams: Record<string, string>;
      responsePath: string;
    } | null;
  };
};

const NONE_PAGINATION = { pagination: "none" as const, paginationConfig: null };

const findByInstanceMock =
  jest.fn<(connectorInstanceId: string) => Promise<EndpointFixture[]>>();
const findByEntityIdMock =
  jest.fn<(connectorEntityId: string) => Promise<EndpointFixture | null>>();
// #440: the sync loop now batches — it reads through the narrow projection
// and writes through the bulk upsert.
const findBySourceIdsForSyncMock = jest.fn<
  (
    connectorEntityId: string,
    sourceIds: string[]
  ) => Promise<
    Array<{
      id: string;
      sourceId: string;
      checksum: string;
      createdBy: string;
      created: number;
    }>
  >
>();
const upsertManyBySourceIdMock =
  jest.fn<(rows: unknown[], client?: unknown) => Promise<unknown[]>>();
const transactionMock =
  jest.fn<(fn: (tx: unknown) => Promise<unknown>) => Promise<unknown>>();
const bulkUpdateSyncedAtMock =
  jest.fn<(ids: string[], syncedAt: number) => Promise<number>>();
const softDeleteBeforeWatermarkMock =
  jest.fn<
    (
      connectorEntityId: string,
      runStartedAt: number,
      userId: string,
      client?: unknown,
      opts?: { chunkSize?: number; sourceIdPattern?: string }
    ) => Promise<string[]>
  >();
const updateInstanceMock = jest.fn<(...args: unknown[]) => Promise<unknown>>();
// #441/#456/#450: the reap mark is best-effort + self-healing; a clean run
// reports `degraded: false`. Named so #1164 can assert a truncated run skips it.
const markDeletedMock = jest.fn(async () => ({ degraded: false, marked: 0 }));
const findColumnDefinitionsMock = jest.fn<
  (orgId: string) => Promise<
    Array<{
      id: string;
      label: string;
      key: string;
      description: string | null;
      type: string;
      createdBy?: string;
    }>
  >
>();

const findFieldMappingsMock = jest.fn<() => Promise<unknown[]>>();
const upsertWideManyMock = jest.fn<() => Promise<void>>();

jest.unstable_mockModule("../../../services/db.service.js", () => ({
  DbService: {
    transaction: transactionMock,
    repository: {
      apiEndpoints: {
        findByInstance: findByInstanceMock,
        findByEntityId: findByEntityIdMock,
      },
      entityRecords: {
        findBySourceIdsForSync: findBySourceIdsForSyncMock,
        upsertManyBySourceId: upsertManyBySourceIdMock,
        bulkUpdateSyncedAt: bulkUpdateSyncedAtMock,
        softDeleteBeforeWatermark: softDeleteBeforeWatermarkMock,
      },
      connectorInstances: { update: updateInstanceMock },
      columnDefinitions: { findByOrganizationId: findColumnDefinitionsMock },
      fieldMappings: { findMany: findFieldMappingsMock },
      wideTable: {
        upsertMany: upsertWideManyMock,
        // #441/#456/#450: the reap mark is best-effort + self-healing; a clean
        // run reports `degraded: false`.
        markDeletedFromRecordsBestEffort: markDeletedMock,
        selectMissingWideRowIds: jest.fn(async () => []),
      },
    },
  },
}));

// Wide-table statement cache + db client are imported by the adapter
// for the post-sync wide-table mirror writes. Stub `get` to return an
// empty columns array so the adapter skips wide-table writes when the
// test doesn't set up field-mapping fixtures, and stub the db client
// so the unchanged-path's UPDATE statement is a no-op.
jest.unstable_mockModule(
  "../../../services/wide-table-statement.cache.js",
  () => ({
    wideTableStatementCache: {
      get: jest.fn(async () => ({ columns: [] })),
    },
  })
);
jest.unstable_mockModule("../../../db/client.js", () => ({
  db: { execute: jest.fn(async () => undefined) },
}));

const {
  restApiAdapter,
  walkRecordsPath,
  assertRecordsArray,
  buildUrl,
  deriveSourceId,
  isStreamingEligible,
  SYNTHETIC_SOURCE_ID_PATTERN,
  configureRestApiAdapterDeps,
  __resetRestApiAdapterDepsForTests,
} = await import("../../../adapters/rest-api/rest-api.adapter.js");
const { ProbeCache } =
  await import("../../../adapters/rest-api/probe-cache.util.js");
const { createStubClassifier, createThrowingClassifier } =
  await import("../../../adapters/rest-api/classifier.stub.js");

/** #1180: a classifier answer with no suggestions, from no model. */
const NO_SUGGESTIONS = { classifications: [], models: [] };
const CLASSIFIER_MODEL = {
  modelId: "claude-haiku-4-5-20251001",
  displayName: "Claude Haiku 4.5",
  account: "platform" as const,
};

const INSTANCE = {
  id: "ci-rest-1",
  organizationId: "org-1",
  connectorDefinitionId: "def-rest-api",
  name: "My REST API",
  status: "active" as const,
  config: { baseUrl: "https://api.example.com", auth: { mode: "none" } },
  credentials: null,
  lastSyncAt: null,
  lastErrorMessage: null,
  enabledCapabilityFlags: null,
  created: 1,
  createdBy: "u1",
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
};

beforeEach(() => {
  findByInstanceMock.mockReset();
  findByEntityIdMock.mockReset();
  bulkUpdateSyncedAtMock.mockReset();
  softDeleteBeforeWatermarkMock.mockReset();
  updateInstanceMock.mockReset();
  findColumnDefinitionsMock.mockReset();
  findColumnDefinitionsMock.mockResolvedValue([]);
  findFieldMappingsMock.mockReset();
  findFieldMappingsMock.mockResolvedValue([]);
  upsertWideManyMock.mockReset();
  upsertWideManyMock.mockResolvedValue(undefined);
  // #440: the batched writer's collaborators. An empty prior-row set means
  // every record classifies as `created`, which is what these suites assert
  // (they exercise auth/pagination/templating, not change detection).
  findBySourceIdsForSyncMock.mockReset();
  findBySourceIdsForSyncMock.mockResolvedValue([]);
  upsertManyBySourceIdMock.mockReset();
  upsertManyBySourceIdMock.mockResolvedValue([]);
  transactionMock.mockReset();
  transactionMock.mockImplementation((fn) => fn("tx"));
  __resetRestApiAdapterDepsForTests();
});

/**
 * Total records handed to the batched writer (#440).
 *
 * These suites used to count `upsertBySourceId` calls, one per record. The
 * sync loop now writes in batches, so the equivalent assertion is the number
 * of rows across every `upsertManyBySourceId` call — same intent (N records
 * written), current mechanism.
 */
function recordsWritten(): number {
  return upsertManyBySourceIdMock.mock.calls.reduce(
    (n, call) => n + (call[0] as unknown[]).length,
    0
  );
}

// ── Pure helpers ─────────────────────────────────────────────────────

describe("walkRecordsPath", () => {
  it("returns the body when path is empty", () => {
    expect(walkRecordsPath([1, 2, 3], "")).toEqual([1, 2, 3]);
  });

  it("walks single-level path", () => {
    expect(walkRecordsPath({ data: [1, 2] }, "data")).toEqual([1, 2]);
  });

  it("walks nested dotted path", () => {
    expect(walkRecordsPath({ a: { b: { c: "x" } } }, "a.b.c")).toBe("x");
  });

  it("throws REST_API_RECORDS_PATH_NOT_FOUND when segment is missing", () => {
    expect(() => walkRecordsPath({ a: 1 }, "a.b")).toThrow(
      expect.objectContaining({ code: ApiCode.REST_API_RECORDS_PATH_NOT_FOUND })
    );
  });

  it("throws REST_API_RECORDS_PATH_NOT_FOUND when top-level key is missing", () => {
    expect(() => walkRecordsPath({ a: 1 }, "b")).toThrow(
      expect.objectContaining({ code: ApiCode.REST_API_RECORDS_PATH_NOT_FOUND })
    );
  });
});

describe("assertRecordsArray", () => {
  it("returns the array when value is an array", () => {
    expect(assertRecordsArray([1, 2], "x")).toEqual([1, 2]);
  });

  it("throws REST_API_RECORDS_PATH_NOT_ARRAY when value is an object", () => {
    expect(() => assertRecordsArray({}, "data")).toThrow(
      expect.objectContaining({ code: ApiCode.REST_API_RECORDS_PATH_NOT_ARRAY })
    );
  });

  it("throws REST_API_RECORDS_PATH_NOT_ARRAY when value is a primitive", () => {
    expect(() => assertRecordsArray("hello", "data")).toThrow(
      expect.objectContaining({ code: ApiCode.REST_API_RECORDS_PATH_NOT_ARRAY })
    );
  });
});

describe("buildUrl", () => {
  it("joins baseUrl + path cleanly", () => {
    expect(buildUrl("https://api.example.com", "/users")).toBe(
      "https://api.example.com/users"
    );
  });

  it("trims trailing slash on baseUrl", () => {
    expect(buildUrl("https://api.example.com/", "/users")).toBe(
      "https://api.example.com/users"
    );
  });

  it("ensures leading slash on path", () => {
    expect(buildUrl("https://api.example.com", "users")).toBe(
      "https://api.example.com/users"
    );
  });

  it("appends query params", () => {
    expect(
      buildUrl("https://api.example.com", "/users", {
        active: "true",
        limit: "10",
      })
    ).toBe("https://api.example.com/users?active=true&limit=10");
  });
});

describe("deriveSourceId", () => {
  it("uses record[idField] when set and non-empty", () => {
    expect(deriveSourceId({ id: "abc" }, "id", "gen-1", 0)).toBe("abc");
  });

  it("coerces numeric idField to string", () => {
    expect(deriveSourceId({ id: 42 }, "id", "gen-1", 0)).toBe("42");
  });

  it("falls back to synthetic when idField is unset", () => {
    expect(deriveSourceId({ id: "abc" }, null, "gen-1", 5)).toBe("api:gen-1:5");
  });

  it("falls back to synthetic when record[idField] is null", () => {
    expect(deriveSourceId({ id: null }, "id", "gen-1", 5)).toBe("api:gen-1:5");
  });

  it("falls back to synthetic when record[idField] is empty string", () => {
    expect(deriveSourceId({ id: "" }, "id", "gen-1", 5)).toBe("api:gen-1:5");
  });

  // ── #439: the generation key must be stable across BullMQ attempts ──
  //
  // It used to be `runStartedAt`, re-minted per attempt, so attempt 2 of
  // one sync shared no source ids with attempt 1 and inserted a second
  // full copy of the dataset (observed: 714,960 live rows for a 397,960
  // -feature source, which then overflowed the stack in #436).

  it("is stable for the same (generationKey, index) regardless of wall clock", () => {
    const first = deriveSourceId({}, null, "job-abc", 7);
    const second = deriveSourceId({}, null, "job-abc", 7);
    expect(first).toBe(second);
    expect(first).toBe("api:job-abc:7");
  });

  it("separates generations so a genuinely new sync still fully replaces", () => {
    expect(deriveSourceId({}, null, "job-abc", 7)).not.toBe(
      deriveSourceId({}, null, "job-def", 7)
    );
  });

  it("keeps indexes distinct within one generation", () => {
    expect(deriveSourceId({}, null, "job-abc", 7)).not.toBe(
      deriveSourceId({}, null, "job-abc", 8)
    );
  });
});

// ── Adapter surface ──────────────────────────────────────────────────

describe("restApiAdapter.discoverEntities", () => {
  it("returns one DiscoveredEntity per configured endpoint", async () => {
    findByInstanceMock.mockResolvedValueOnce([
      {
        entity: { id: "e1", key: "users", label: "Users" },
        config: {
          path: "/users",
          method: "GET",
          recordsPath: "",
          idField: "id",
          ...NONE_PAGINATION,
        },
      },
      {
        entity: { id: "e2", key: "posts", label: "Posts" },
        config: {
          path: "/posts",
          method: "GET",
          recordsPath: "data",
          idField: null,
          ...NONE_PAGINATION,
        },
      },
    ]);

    const entities = await restApiAdapter.discoverEntities(INSTANCE);
    expect(entities).toEqual([
      { key: "users", label: "Users" },
      { key: "posts", label: "Posts" },
    ]);
  });

  it("returns empty array when no endpoints are configured", async () => {
    findByInstanceMock.mockResolvedValueOnce([]);
    const entities = await restApiAdapter.discoverEntities(INSTANCE);
    expect(entities).toEqual([]);
  });
});

describe("restApiAdapter.assertSyncEligibility", () => {
  it("returns ok: false REST_API_NO_ENDPOINTS_CONFIGURED when no endpoints", async () => {
    findByInstanceMock.mockResolvedValueOnce([]);
    const result = await restApiAdapter.assertSyncEligibility!(INSTANCE);
    expect(result).toEqual({
      ok: false,
      reasonCode: ApiCode.REST_API_NO_ENDPOINTS_CONFIGURED,
      reason: expect.any(String),
    });
  });

  it("returns ok: true when at least one endpoint exists (none-auth)", async () => {
    findByInstanceMock.mockResolvedValueOnce([
      {
        entity: { id: "e1", key: "users", label: "Users" },
        config: {
          path: "/users",
          method: "GET",
          recordsPath: "",
          idField: "id",
          ...NONE_PAGINATION,
        },
      },
    ]);
    const result = await restApiAdapter.assertSyncEligibility!(INSTANCE);
    expect(result).toEqual({ ok: true });
  });

  it("returns ok: false REST_API_MISSING_CREDENTIALS for bearer mode with no credentials", async () => {
    findByInstanceMock.mockResolvedValueOnce([
      {
        entity: { id: "e1", key: "users", label: "Users" },
        config: {
          path: "/users",
          method: "GET",
          recordsPath: "",
          idField: "id",
          ...NONE_PAGINATION,
        },
      },
    ]);
    const result = await restApiAdapter.assertSyncEligibility!({
      ...INSTANCE,
      config: { baseUrl: "https://api.example.com", auth: { mode: "bearer" } },
      credentials: null,
    });
    expect(result).toEqual({
      ok: false,
      reasonCode: ApiCode.REST_API_MISSING_CREDENTIALS,
      reason: expect.any(String),
    });
  });

  it("returns ok: true for bearer mode with a populated token", async () => {
    findByInstanceMock.mockResolvedValueOnce([
      {
        entity: { id: "e1", key: "users", label: "Users" },
        config: {
          path: "/users",
          method: "GET",
          recordsPath: "",
          idField: "id",
          ...NONE_PAGINATION,
        },
      },
    ]);
    const result = await restApiAdapter.assertSyncEligibility!({
      ...INSTANCE,
      config: { baseUrl: "https://api.example.com", auth: { mode: "bearer" } },
      credentials: { mode: "bearer", token: "tok" } as never,
    });
    expect(result).toEqual({ ok: true });
  });
});

// ── syncInstance auth wiring ─────────────────────────────────────────

describe("restApiAdapter.syncInstance — auth", () => {
  let originalFetch: typeof globalThis.fetch;
  let fetchMock: jest.Mock<typeof globalThis.fetch>;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    fetchMock = jest.fn<typeof globalThis.fetch>();
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;

    findByInstanceMock.mockResolvedValue([
      {
        entity: { id: "e1", key: "users", label: "Users" },
        config: {
          path: "/users",
          method: "GET",
          recordsPath: "",
          idField: "id",
          ...NONE_PAGINATION,
        },
      },
    ]);
    bulkUpdateSyncedAtMock.mockResolvedValue(0);
    softDeleteBeforeWatermarkMock.mockResolvedValue([]);
    updateInstanceMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  const okBody = () =>
    new Response(JSON.stringify([{ id: "u1" }]), {
      status: 200,
      headers: { "content-type": "application/json" },
    });

  it("applies apiKey/header auth to every outbound request", async () => {
    fetchMock.mockResolvedValueOnce(okBody());

    await restApiAdapter.syncInstance!(
      {
        ...INSTANCE,
        config: {
          baseUrl: "https://api.example.com",
          auth: { mode: "apiKey", keyName: "X-API-Key", placement: "header" },
        },
        credentials: { mode: "apiKey", value: "secret" } as never,
      },
      "u1"
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0]!;
    expect((init?.headers as Record<string, string>)["X-API-Key"]).toBe(
      "secret"
    );
  });

  it("applies apiKey/query auth by appending the param to the url", async () => {
    fetchMock.mockResolvedValueOnce(okBody());

    await restApiAdapter.syncInstance!(
      {
        ...INSTANCE,
        config: {
          baseUrl: "https://api.example.com",
          auth: { mode: "apiKey", keyName: "api_key", placement: "query" },
        },
        credentials: { mode: "apiKey", value: "abc" } as never,
      },
      "u1"
    );

    const [url] = fetchMock.mock.calls[0]!;
    expect(new URL(url as string).searchParams.get("api_key")).toBe("abc");
  });

  it("applies bearer auth as Authorization: Bearer <token>", async () => {
    fetchMock.mockResolvedValueOnce(okBody());

    await restApiAdapter.syncInstance!(
      {
        ...INSTANCE,
        config: {
          baseUrl: "https://api.example.com",
          auth: { mode: "bearer" },
        },
        credentials: { mode: "bearer", token: "tok" } as never,
      },
      "u1"
    );

    const [, init] = fetchMock.mock.calls[0]!;
    expect((init?.headers as Record<string, string>).Authorization).toBe(
      "Bearer tok"
    );
  });

  it("applies basic auth as Authorization: Basic <base64(user:pass)>", async () => {
    fetchMock.mockResolvedValueOnce(okBody());

    await restApiAdapter.syncInstance!(
      {
        ...INSTANCE,
        config: { baseUrl: "https://api.example.com", auth: { mode: "basic" } },
        credentials: {
          mode: "basic",
          username: "u",
          password: "p",
        } as never,
      },
      "u1"
    );

    const [, init] = fetchMock.mock.calls[0]!;
    const expected = "Basic " + Buffer.from("u:p", "utf8").toString("base64");
    expect((init?.headers as Record<string, string>).Authorization).toBe(
      expected
    );
  });

  it("remaps a 401 from upstream to REST_API_AUTH_FAILED", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response("unauthorized", {
        status: 401,
        headers: { "content-type": "text/plain" },
      })
    );

    await expect(
      restApiAdapter.syncInstance!(
        {
          ...INSTANCE,
          config: {
            baseUrl: "https://api.example.com",
            auth: { mode: "bearer" },
          },
          credentials: { mode: "bearer", token: "tok" } as never,
        },
        "u1"
      )
    ).rejects.toMatchObject({
      code: ApiCode.REST_API_AUTH_FAILED,
      details: expect.objectContaining({ status: 401 }),
    });
  });

  it("remaps a 403 from upstream to REST_API_AUTH_FAILED", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response("forbidden", {
        status: 403,
        headers: { "content-type": "text/plain" },
      })
    );

    await expect(
      restApiAdapter.syncInstance!(
        {
          ...INSTANCE,
          config: {
            baseUrl: "https://api.example.com",
            auth: { mode: "bearer" },
          },
          credentials: { mode: "bearer", token: "tok" } as never,
        },
        "u1"
      )
    ).rejects.toMatchObject({
      code: ApiCode.REST_API_AUTH_FAILED,
      details: expect.objectContaining({ status: 403 }),
    });
  });

  it("leaves non-auth fetch failures unchanged (500 stays REST_API_FETCH_FAILED)", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response("oops", {
        status: 500,
        headers: { "content-type": "text/plain" },
      })
    );

    await expect(
      restApiAdapter.syncInstance!(
        {
          ...INSTANCE,
          config: {
            baseUrl: "https://api.example.com",
            auth: { mode: "bearer" },
          },
          credentials: { mode: "bearer", token: "tok" } as never,
        },
        "u1"
      )
    ).rejects.toMatchObject({
      code: ApiCode.REST_API_FETCH_FAILED,
    });
  });

  it("throws REST_API_AUTH_FAILED on config / credentials mode mismatch", async () => {
    // No fetch should fire — applyAuth rejects before the request.
    fetchMock.mockResolvedValue(okBody());

    await expect(
      restApiAdapter.syncInstance!(
        {
          ...INSTANCE,
          config: {
            baseUrl: "https://api.example.com",
            auth: { mode: "bearer" },
          },
          credentials: { mode: "apiKey", value: "x" } as never,
        },
        "u1"
      )
    ).rejects.toMatchObject({
      code: ApiCode.REST_API_AUTH_FAILED,
      details: expect.objectContaining({
        mismatch: { configMode: "bearer", credentialsMode: "apiKey" },
      }),
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

// ── syncInstance pagination + templating ─────────────────────────────

describe("restApiAdapter.syncInstance — pagination + templating", () => {
  let originalFetch: typeof globalThis.fetch;
  let fetchMock: jest.Mock<typeof globalThis.fetch>;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    fetchMock = jest.fn<typeof globalThis.fetch>();
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
    bulkUpdateSyncedAtMock.mockResolvedValue(0);
    softDeleteBeforeWatermarkMock.mockResolvedValue([]);
    updateInstanceMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  const okResponse = (
    records: unknown[],
    headers: Record<string, string> = {}
  ) =>
    new Response(JSON.stringify(records), {
      status: 200,
      headers: { "content-type": "application/json", ...headers },
    });

  it("pageOffset: walks pages 1, 2, 3 with ?page=N and terminates on an empty page", async () => {
    findByInstanceMock.mockResolvedValueOnce([
      {
        entity: { id: "e1", key: "users", label: "Users" },
        config: {
          path: "/users",
          method: "GET",
          recordsPath: "",
          idField: "id",
          pagination: "pageOffset",
          paginationConfig: {
            style: "page",
            param: "page",
            pageSize: 2,
            startPage: 1,
            stopOnShortPage: false,
          },
        },
      },
    ]);
    fetchMock
      .mockResolvedValueOnce(okResponse([{ id: "a" }, { id: "b" }]))
      .mockResolvedValueOnce(okResponse([{ id: "c" }, { id: "d" }]))
      .mockResolvedValueOnce(okResponse([]));

    await restApiAdapter.syncInstance!(INSTANCE, "u1");

    expect(fetchMock).toHaveBeenCalledTimes(3);
    const urls = fetchMock.mock.calls.map((c) => c[0] as string);
    expect(new URL(urls[0]).searchParams.get("page")).toBe("1");
    expect(new URL(urls[1]).searchParams.get("page")).toBe("2");
    expect(new URL(urls[2]).searchParams.get("page")).toBe("3");
    expect(recordsWritten()).toBe(4);
  });

  it("fails at the platform ceiling when an upstream never ends, naming the per-endpoint limits (#1164)", async () => {
    findByInstanceMock.mockResolvedValueOnce([
      {
        entity: { id: "e1", key: "users", label: "Users" },
        config: {
          path: "/users",
          method: "GET",
          recordsPath: "",
          idField: "id",
          pagination: "linkHeader",
          paginationConfig: null,
        },
      },
    ]);
    let n = 0;
    fetchMock.mockImplementation(async () => {
      n += 1;
      return okResponse([{ id: `r${n}` }], {
        link: `<https://api.example.com/users?page=${n + 1}>; rel="next"`,
      });
    });

    await expect(
      restApiAdapter.syncInstance!(INSTANCE, "u1")
    ).rejects.toMatchObject({
      code: ApiCode.REST_API_PAGINATION_EXCEEDED,
      message: expect.stringContaining(
        "Set Max pages or Max records on this endpoint"
      ),
    });
    expect(fetchMock).toHaveBeenCalledTimes(1000);
  });

  // #458 (supersedes the #94 curve regression). Progress during pagination
  // is a cumulative RECORD count, never a synthetic percent: the old
  // asymptotic page curve read 90% at 31% of a 397,960-record layer. The
  // only asserted percents are the real phase milestones (0 at start, 100
  // after the final updateInstance) — everything in between is
  // `{ processed }` with no percent and, absent a count probe, no total.
  it("reports cumulative records processed per page — no curve, no synthetic percent (#458)", async () => {
    findByInstanceMock.mockResolvedValueOnce([
      {
        entity: { id: "e1", key: "users", label: "Users" },
        config: {
          path: "/users",
          method: "GET",
          recordsPath: "",
          idField: "id",
          pagination: "pageOffset",
          paginationConfig: {
            style: "page",
            param: "page",
            pageSize: 2,
            startPage: 1,
            stopOnShortPage: false,
          },
        },
      },
    ]);
    fetchMock
      .mockResolvedValueOnce(okResponse([{ id: "a" }, { id: "b" }]))
      .mockResolvedValueOnce(okResponse([{ id: "c" }, { id: "d" }]))
      .mockResolvedValueOnce(okResponse([]));

    const progress = jest.fn<(update: SyncProgressUpdate) => void>();
    await restApiAdapter.syncInstance!(INSTANCE, "u1", { progress });

    const calls = progress.mock.calls.map((c) => c[0]);
    // Asserted milestones bracket the run.
    expect(calls[0]).toEqual({ percent: 0 });
    expect(calls[calls.length - 1]).toEqual({ percent: 100 });
    // No 95 finalize tick, no percent anywhere between the milestones.
    const between = calls.slice(1, -1);
    expect(between.length).toBeGreaterThan(0);
    for (const update of between) {
      expect(update.percent).toBeUndefined();
      expect(update.total).toBeUndefined();
      expect(update.processed).toEqual(expect.any(Number));
    }
    // Cumulative records, monotonic non-decreasing: pages of 2+2+0.
    const processed = between.map((u) => u.processed!);
    expect(processed[0]).toBe(2);
    expect(Math.max(...processed)).toBe(4);
    for (let i = 1; i < processed.length; i++) {
      expect(processed[i]).toBeGreaterThanOrEqual(processed[i - 1]);
    }
  });

  // #458: a multi-endpoint sync accumulates `processed` across endpoints —
  // the second endpoint's reports include the first's records. (The old
  // per-endpoint percent-band slicing died with the curve.)
  it("accumulates processed across endpoints (#458)", async () => {
    findByInstanceMock.mockResolvedValueOnce([
      {
        entity: { id: "e1", key: "users", label: "Users" },
        config: {
          path: "/users",
          method: "GET",
          recordsPath: "",
          idField: "id",
          pagination: "pageOffset",
          paginationConfig: {
            style: "page",
            param: "page",
            pageSize: 2,
            startPage: 1,
            stopOnShortPage: true,
          },
        },
      },
      {
        entity: { id: "e2", key: "teams", label: "Teams" },
        config: {
          path: "/teams",
          method: "GET",
          recordsPath: "",
          idField: "id",
          pagination: "pageOffset",
          paginationConfig: {
            style: "page",
            param: "page",
            pageSize: 2,
            startPage: 1,
            stopOnShortPage: true,
          },
        },
      },
    ]);
    fetchMock
      // e1: one full page then a short page → 3 records.
      .mockResolvedValueOnce(okResponse([{ id: "a" }, { id: "b" }]))
      .mockResolvedValueOnce(okResponse([{ id: "c" }]))
      // e2: one short page → 1 record.
      .mockResolvedValueOnce(okResponse([{ id: "d" }]));

    const progress = jest.fn<(update: SyncProgressUpdate) => void>();
    await restApiAdapter.syncInstance!(INSTANCE, "u1", { progress });

    const processed = progress.mock.calls
      .map((c) => c[0].processed)
      .filter((p): p is number => p != null);
    // e1 reports 2 then 3; e2's report sits on top of e1's 3 records.
    expect(processed).toContain(3);
    expect(Math.max(...processed)).toBe(4);
    for (let i = 1; i < processed.length; i++) {
      expect(processed[i]).toBeGreaterThanOrEqual(processed[i - 1]);
    }
  });

  it("cursor: page 1 has no cursor; page 2 carries ?cursor=a; terminates on null", async () => {
    findByInstanceMock.mockResolvedValueOnce([
      {
        entity: { id: "e1", key: "users", label: "Users" },
        config: {
          path: "/users",
          method: "GET",
          recordsPath: "items",
          idField: "id",
          pagination: "cursor",
          paginationConfig: {
            cursorParam: "cursor",
            cursorPlacement: "query",
            cursorResponsePath: "meta.next",
          },
        },
      },
    ]);
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ items: [{ id: "a" }], meta: { next: "c2" } }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ items: [{ id: "b" }], meta: { next: null } }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          }
        )
      );

    await restApiAdapter.syncInstance!(INSTANCE, "u1");

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const urls = fetchMock.mock.calls.map((c) => c[0] as string);
    expect(new URL(urls[0]).searchParams.get("cursor")).toBeNull();
    expect(new URL(urls[1]).searchParams.get("cursor")).toBe("c2");
  });

  it("linkHeader: page 2's URL comes from the Link header (overrideUrl)", async () => {
    findByInstanceMock.mockResolvedValueOnce([
      {
        entity: { id: "e1", key: "users", label: "Users" },
        config: {
          path: "/users",
          method: "GET",
          recordsPath: "",
          idField: "id",
          pagination: "linkHeader",
          paginationConfig: null,
        },
      },
    ]);
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify([{ id: "a" }]), {
          status: 200,
          headers: {
            "content-type": "application/json",
            link: '<https://api.example.com/users?page=2>; rel="next"',
          },
        })
      )
      .mockResolvedValueOnce(okResponse([{ id: "b" }]));

    await restApiAdapter.syncInstance!(INSTANCE, "u1");

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const urls = fetchMock.mock.calls.map((c) => c[0] as string);
    expect(urls[0]).toBe("https://api.example.com/users");
    expect(urls[1]).toBe("https://api.example.com/users?page=2");
  });

  it("templates {{pageNumber}} into a queryParams value per page", async () => {
    findByInstanceMock.mockResolvedValueOnce([
      {
        entity: { id: "e1", key: "users", label: "Users" },
        config: {
          path: "/users",
          method: "GET",
          recordsPath: "",
          idField: "id",
          queryParams: { since: "{{pageNumber}}" },
          pagination: "pageOffset",
          paginationConfig: {
            style: "page",
            param: "page",
            pageSize: 1,
            startPage: 1,
            stopOnShortPage: true,
          },
        },
      },
    ]);
    fetchMock
      .mockResolvedValueOnce(okResponse([{ id: "a" }]))
      .mockResolvedValueOnce(okResponse([]));

    await restApiAdapter.syncInstance!(INSTANCE, "u1");

    const u1 = new URL(fetchMock.mock.calls[0]![0] as string);
    expect(u1.searchParams.get("since")).toBe("1");
  });

  it("templates {{pageNumber}} into a POST bodyTemplate per page", async () => {
    findByInstanceMock.mockResolvedValueOnce([
      {
        entity: { id: "e1", key: "users", label: "Users" },
        config: {
          path: "/users",
          method: "POST",
          recordsPath: "",
          idField: "id",
          bodyTemplate: '{"page":{{pageNumber}}}',
          pagination: "pageOffset",
          paginationConfig: {
            style: "page",
            param: "page",
            pageSize: 1,
            startPage: 1,
            stopOnShortPage: true,
          },
        },
      },
    ]);
    fetchMock
      .mockResolvedValueOnce(okResponse([{ id: "a" }]))
      .mockResolvedValueOnce(okResponse([]));

    await restApiAdapter.syncInstance!(INSTANCE, "u1");

    const init1 = fetchMock.mock.calls[0]![1];
    expect(init1?.body).toBe('{"page":1}');
    const init2 = fetchMock.mock.calls[1]![1];
    expect(init2?.body).toBe('{"page":2}');
  });

  it("propagates REST_API_PAGINATION_INVALID when paginationConfig fails Zod", async () => {
    findByInstanceMock.mockResolvedValueOnce([
      {
        entity: { id: "e1", key: "users", label: "Users" },
        config: {
          path: "/users",
          method: "GET",
          recordsPath: "",
          idField: "id",
          // cursor needs cursorResponsePath
          pagination: "cursor",
          paginationConfig: { cursorParam: "cursor" },
        },
      },
    ]);

    await expect(
      restApiAdapter.syncInstance!(INSTANCE, "u1")
    ).rejects.toMatchObject({
      code: ApiCode.REST_API_PAGINATION_INVALID,
    });
  });

  // ── transform-bearing sync (slice 5) ────────────────────────────────

  it("transform-bearing endpoint: sync yields transformed records page-by-page", async () => {
    findByInstanceMock.mockResolvedValueOnce([
      {
        entity: { id: "e1", key: "users", label: "Users" },
        config: {
          path: "/users",
          method: "GET",
          recordsPath: "",
          transform:
            'data.{ "id": id, "user_name": user.name, "user_email": user.email }',
          idField: "id",
          pagination: "pageOffset",
          paginationConfig: {
            style: "page",
            param: "page",
            pageSize: 2,
            startPage: 1,
            stopOnShortPage: false,
          },
        },
      },
    ]);
    fetchMock
      .mockResolvedValueOnce(
        okResponse({
          data: [
            { id: 1, user: { name: "Ada", email: "ada@x.test" } },
            { id: 2, user: { name: "Grace", email: "grace@x.test" } },
          ],
        } as unknown as unknown[])
      )
      .mockResolvedValueOnce(okResponse({ data: [] } as unknown as unknown[]));

    await restApiAdapter.syncInstance!(INSTANCE, "u1");

    // Two outbound requests (page 1 with records, page 2 empty → stop).
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // The reconciler saw the flat records — assert via upsert calls.
    expect(recordsWritten()).toBe(2);
    const upsertedDatas = upsertManyBySourceIdMock.mock.calls.flatMap((call) =>
      (call[0] as Array<{ data: Record<string, unknown> }>).map(
        (row) => row.data
      )
    );
    expect(upsertedDatas).toHaveLength(2);
    for (const data of upsertedDatas) {
      expect(Object.keys(data).sort()).toEqual([
        "id",
        "user_email",
        "user_name",
      ]);
    }
  });

  it("transform parse error during sync fails the page with REST_API_TRANSFORM_FAILED", async () => {
    findByInstanceMock.mockResolvedValueOnce([
      {
        entity: { id: "e1", key: "users", label: "Users" },
        config: {
          path: "/users",
          method: "GET",
          recordsPath: "",
          transform: "data.{ unclosed",
          idField: "id",
          pagination: "none",
          paginationConfig: null,
        },
      },
    ]);
    fetchMock.mockResolvedValueOnce(
      okResponse({ data: [{ id: 1 }] } as unknown as unknown[])
    );

    await expect(
      restApiAdapter.syncInstance!(INSTANCE, "u1")
    ).rejects.toMatchObject({
      code: ApiCode.REST_API_TRANSFORM_FAILED,
    });
    expect(recordsWritten()).toBe(0);
  });
});

// ── testConnection ────────────────────────────────────────────────────

// ── #458: totalCount pre-flight probe ────────────────────────────────
//
// When EVERY endpoint carries a `totalCount` config, the sync issues one
// best-effort count request per endpoint before pagination and attaches the
// summed total to each `{ processed }` update. Any failure — HTTP error,
// non-numeric value, missing config on any endpoint — degrades to an
// unknown total; it never fails or retries the sync.
describe("restApiAdapter.syncInstance — totalCount probe (#458)", () => {
  let originalFetch: typeof globalThis.fetch;
  let fetchMock: jest.Mock<typeof globalThis.fetch>;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    fetchMock = jest.fn<typeof globalThis.fetch>();
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
    bulkUpdateSyncedAtMock.mockResolvedValue(0);
    softDeleteBeforeWatermarkMock.mockResolvedValue([]);
    updateInstanceMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });

  const PAGED = (
    path: string,
    extra: Partial<EndpointFixture["config"]> = {}
  ) =>
    ({
      path,
      method: "GET" as const,
      recordsPath: "",
      idField: "id",
      pagination: "pageOffset",
      paginationConfig: {
        style: "page",
        param: "page",
        pageSize: 2,
        startPage: 1,
        stopOnShortPage: true,
      },
      ...extra,
    }) as EndpointFixture["config"];

  const ARCGIS_PROBE = {
    queryParams: { returnCountOnly: "true" },
    responsePath: "count",
  };

  it("attaches the probed total to every processed update; probe params merge over the endpoint's", async () => {
    findByInstanceMock.mockResolvedValueOnce([
      {
        entity: { id: "e1", key: "parcels", label: "Parcels" },
        config: PAGED("/query", {
          queryParams: { f: "json" },
          totalCount: ARCGIS_PROBE,
        }),
      },
    ]);
    fetchMock
      .mockResolvedValueOnce(json({ count: 3 })) // probe
      .mockResolvedValueOnce(json([{ id: "a" }, { id: "b" }]))
      .mockResolvedValueOnce(json([{ id: "c" }]));

    const progress = jest.fn<(update: SyncProgressUpdate) => void>();
    await restApiAdapter.syncInstance!(INSTANCE, "u1", { progress });

    // The probe hit the same path with BOTH the endpoint's params and the
    // probe's overrides; the data pages carry no probe params.
    const probeUrl = new URL(fetchMock.mock.calls[0]![0] as string);
    expect(probeUrl.pathname).toBe("/query");
    expect(probeUrl.searchParams.get("returnCountOnly")).toBe("true");
    expect(probeUrl.searchParams.get("f")).toBe("json");
    const pageUrl = new URL(fetchMock.mock.calls[1]![0] as string);
    expect(pageUrl.searchParams.get("returnCountOnly")).toBeNull();

    const detailUpdates = progress.mock.calls
      .map((c) => c[0])
      .filter((u) => u.processed != null);
    expect(detailUpdates.length).toBeGreaterThan(0);
    for (const update of detailUpdates) {
      expect(update.total).toBe(3);
    }
  });

  it("#808: templates the probe's params as the first page's request", async () => {
    findByInstanceMock.mockResolvedValueOnce([
      {
        entity: { id: "e1", key: "parcels", label: "Parcels" },
        config: PAGED("/query", {
          queryParams: { page: "{{pageNumber}}", after: "{{cursor}}" },
          paginationConfig: {
            style: "page",
            param: "p",
            pageSize: 2,
            startPage: 3,
            stopOnShortPage: true,
          },
          totalCount: ARCGIS_PROBE,
        }),
      },
    ]);
    fetchMock
      .mockResolvedValueOnce(json({ count: 1 })) // probe
      .mockResolvedValueOnce(json([{ id: "a" }]));

    const progress = jest.fn<(update: SyncProgressUpdate) => void>();
    await restApiAdapter.syncInstance!(INSTANCE, "u1", { progress });

    const probeUrl = new URL(fetchMock.mock.calls[0]![0] as string);
    expect(probeUrl.searchParams.get("page")).toBe("3");
    expect(probeUrl.searchParams.get("after")).toBe("");
    expect(probeUrl.searchParams.get("returnCountOnly")).toBe("true");
  });

  it("reuses the endpoint's POST method and body for the probe", async () => {
    findByInstanceMock.mockResolvedValueOnce([
      {
        entity: { id: "e1", key: "parcels", label: "Parcels" },
        config: PAGED("/query", {
          method: "POST",
          bodyTemplate: '{"where":"1=1"}',
          totalCount: ARCGIS_PROBE,
        }),
      },
    ]);
    fetchMock
      .mockResolvedValueOnce(json({ count: 1 }))
      .mockResolvedValueOnce(json([{ id: "a" }]));

    const progress = jest.fn<(update: SyncProgressUpdate) => void>();
    await restApiAdapter.syncInstance!(INSTANCE, "u1", { progress });

    const [, probeInit] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(probeInit.method).toBe("POST");
    expect(probeInit.body).toBe('{"where":"1=1"}');
  });

  it("a failing probe degrades to unknown total and never fails the sync", async () => {
    findByInstanceMock.mockResolvedValueOnce([
      {
        entity: { id: "e1", key: "parcels", label: "Parcels" },
        config: PAGED("/query", { totalCount: ARCGIS_PROBE }),
      },
    ]);
    fetchMock
      .mockResolvedValueOnce(json({ error: "boom" }, 500)) // probe fails
      .mockResolvedValueOnce(json([{ id: "a" }]));

    const progress = jest.fn<(update: SyncProgressUpdate) => void>();
    const result = await restApiAdapter.syncInstance!(INSTANCE, "u1", {
      progress,
    });

    expect(result.recordCounts.created).toBe(1);
    for (const [update] of progress.mock.calls) {
      expect(update.total).toBeUndefined();
    }
  });

  it("a non-numeric probe value degrades to unknown total", async () => {
    findByInstanceMock.mockResolvedValueOnce([
      {
        entity: { id: "e1", key: "parcels", label: "Parcels" },
        config: PAGED("/query", { totalCount: ARCGIS_PROBE }),
      },
    ]);
    fetchMock
      .mockResolvedValueOnce(json({ count: "not-a-number" }))
      .mockResolvedValueOnce(json([{ id: "a" }]));

    const progress = jest.fn<(update: SyncProgressUpdate) => void>();
    await restApiAdapter.syncInstance!(INSTANCE, "u1", { progress });

    for (const [update] of progress.mock.calls) {
      expect(update.total).toBeUndefined();
    }
  });

  it("no total when only some endpoints carry a probe config — and no probe is issued", async () => {
    findByInstanceMock.mockResolvedValueOnce([
      {
        entity: { id: "e1", key: "parcels", label: "Parcels" },
        config: PAGED("/a", { totalCount: ARCGIS_PROBE }),
      },
      {
        entity: { id: "e2", key: "owners", label: "Owners" },
        config: PAGED("/b"),
      },
    ]);
    fetchMock
      .mockResolvedValueOnce(json([{ id: "a" }]))
      .mockResolvedValueOnce(json([{ id: "b" }]));

    const progress = jest.fn<(update: SyncProgressUpdate) => void>();
    await restApiAdapter.syncInstance!(INSTANCE, "u1", { progress });

    // Two data pages, zero probe requests.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const url of fetchMock.mock.calls.map((c) => c[0] as string)) {
      expect(new URL(url).searchParams.get("returnCountOnly")).toBeNull();
    }
    for (const [update] of progress.mock.calls) {
      expect(update.total).toBeUndefined();
    }
  });

  it("sums both endpoints' counts into one total on every update", async () => {
    findByInstanceMock.mockResolvedValueOnce([
      {
        entity: { id: "e1", key: "parcels", label: "Parcels" },
        config: PAGED("/a", { totalCount: ARCGIS_PROBE }),
      },
      {
        entity: { id: "e2", key: "owners", label: "Owners" },
        config: PAGED("/b", { totalCount: ARCGIS_PROBE }),
      },
    ]);
    fetchMock
      .mockResolvedValueOnce(json({ count: 1 })) // probe e1
      .mockResolvedValueOnce(json({ count: 1 })) // probe e2
      .mockResolvedValueOnce(json([{ id: "a" }]))
      .mockResolvedValueOnce(json([{ id: "b" }]));

    const progress = jest.fn<(update: SyncProgressUpdate) => void>();
    await restApiAdapter.syncInstance!(INSTANCE, "u1", { progress });

    const detailUpdates = progress.mock.calls
      .map((c) => c[0])
      .filter((u) => u.processed != null);
    expect(detailUpdates.length).toBeGreaterThan(0);
    for (const update of detailUpdates) {
      expect(update.total).toBe(2);
    }
    expect(detailUpdates[detailUpdates.length - 1]!.processed).toBe(2);
  });
});

describe("restApiAdapter.testConnection", () => {
  let originalFetch: typeof globalThis.fetch;
  let fetchMock: jest.Mock<typeof globalThis.fetch>;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    fetchMock = jest.fn<typeof globalThis.fetch>();
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  const endpointFixture = (
    overrides: Partial<EndpointFixture> = {}
  ): EndpointFixture => ({
    entity: {
      id: "ent-users",
      key: "users",
      label: "Users",
      connectorInstanceId: INSTANCE.id,
      ...(overrides.entity ?? {}),
    },
    config: {
      path: "/users",
      method: "GET",
      recordsPath: "",
      idField: "id",
      ...NONE_PAGINATION,
      ...(overrides.config ?? {}),
    },
  });

  it("returns { ok: true, sample } with the first 5 records when more are returned", async () => {
    findByEntityIdMock.mockResolvedValueOnce(endpointFixture());
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify([
          { id: "1" },
          { id: "2" },
          { id: "3" },
          { id: "4" },
          { id: "5" },
          { id: "6" },
          { id: "7" },
        ]),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    );

    const result = await restApiAdapter.testConnection!(INSTANCE as never, {
      endpointEntityId: "ent-users",
    });

    expect(result).toEqual({
      ok: true,
      sample: [{ id: "1" }, { id: "2" }, { id: "3" }, { id: "4" }, { id: "5" }],
    });
  });

  // #810: the test dialog shows what a sync would store.
  it("returns a NUL-stripped sample", async () => {
    findByEntityIdMock.mockResolvedValueOnce(endpointFixture());
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify([{ id: "b\u0000", "na\u0000me": "x" }]), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    );

    const result = await restApiAdapter.testConnection!(INSTANCE as never, {
      endpointEntityId: "ent-users",
    });

    expect(result).toEqual({ ok: true, sample: [{ id: "b", name: "x" }] });
  });

  it("returns all records as the sample when fewer than 5 are returned", async () => {
    findByEntityIdMock.mockResolvedValueOnce(endpointFixture());
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify([{ id: "1" }, { id: "2" }]), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    );

    const result = await restApiAdapter.testConnection!(INSTANCE as never, {
      endpointEntityId: "ent-users",
    });

    expect(result).toEqual({ ok: true, sample: [{ id: "1" }, { id: "2" }] });
  });

  it("returns { ok: false, code: REST_API_AUTH_FAILED } on 401", async () => {
    findByEntityIdMock.mockResolvedValueOnce(endpointFixture());
    fetchMock.mockResolvedValueOnce(
      new Response("unauthorized", {
        status: 401,
        headers: { "content-type": "text/plain" },
      })
    );

    const result = await restApiAdapter.testConnection!(
      {
        ...INSTANCE,
        config: {
          baseUrl: "https://api.example.com",
          auth: { mode: "bearer" },
        },
        credentials: { mode: "bearer", token: "tok" } as never,
      },
      { endpointEntityId: "ent-users" }
    );

    expect(result).toMatchObject({
      ok: false,
      code: ApiCode.REST_API_AUTH_FAILED,
    });
  });

  it("returns { ok: false, code: REST_API_RECORDS_PATH_NOT_ARRAY } when recordsPath resolves to a non-array", async () => {
    findByEntityIdMock.mockResolvedValueOnce(
      endpointFixture({
        config: {
          path: "/users",
          method: "GET",
          recordsPath: "data",
          idField: null,
          ...NONE_PAGINATION,
        },
      })
    );
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ data: { not: "an array" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    );

    const result = await restApiAdapter.testConnection!(INSTANCE as never, {
      endpointEntityId: "ent-users",
    });

    expect(result).toMatchObject({
      ok: false,
      code: ApiCode.REST_API_RECORDS_PATH_NOT_ARRAY,
    });
  });

  it("returns { ok: false, code: REST_API_ENDPOINT_NOT_FOUND } when the endpoint isn't configured on the instance", async () => {
    findByEntityIdMock.mockResolvedValueOnce(null);

    const result = await restApiAdapter.testConnection!(INSTANCE as never, {
      endpointEntityId: "missing",
    });

    expect(result).toMatchObject({
      ok: false,
      code: ApiCode.REST_API_ENDPOINT_NOT_FOUND,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns { ok: false, code: REST_API_ENDPOINT_NOT_FOUND } when the endpoint belongs to a different instance", async () => {
    findByEntityIdMock.mockResolvedValueOnce(
      endpointFixture({
        entity: {
          id: "ent-users",
          key: "users",
          label: "Users",
          connectorInstanceId: "other-instance",
        },
      })
    );

    const result = await restApiAdapter.testConnection!(INSTANCE as never, {
      endpointEntityId: "ent-users",
    });

    expect(result).toMatchObject({
      ok: false,
      code: ApiCode.REST_API_ENDPOINT_NOT_FOUND,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns { ok: false, code: REST_API_ENDPOINT_NOT_FOUND } when endpointEntityId is missing from params", async () => {
    const result = await restApiAdapter.testConnection!(INSTANCE as never, {});
    expect(result).toMatchObject({
      ok: false,
      code: ApiCode.REST_API_ENDPOINT_NOT_FOUND,
    });
    expect(findByEntityIdMock).not.toHaveBeenCalled();
  });
});

// ── toPublicAccountInfo ──────────────────────────────────────────────

describe("restApiAdapter.toPublicAccountInfo", () => {
  it("returns the instance's baseUrl as the identity label", () => {
    const out = restApiAdapter.toPublicAccountInfo!(null, INSTANCE as never);
    expect(out).toEqual({
      identity: "https://api.example.com",
      metadata: {},
    });
  });

  it("ignores credentials — only baseUrl drives the label", () => {
    const out = restApiAdapter.toPublicAccountInfo!(
      { mode: "bearer", token: "tok" } as Record<string, unknown>,
      INSTANCE as never
    );
    expect(out.identity).toBe("https://api.example.com");
  });

  it("falls back to a generic label when config.baseUrl is missing", () => {
    const out = restApiAdapter.toPublicAccountInfo!(null, {
      ...INSTANCE,
      config: { auth: { mode: "none" } },
    } as never);
    expect(out.identity).toBe("API");
  });

  it("falls back to a generic label when instance is not provided", () => {
    const out = restApiAdapter.toPublicAccountInfo!(null);
    expect(out.identity).toBe("API");
  });
});

// ── discoverColumnsWithSamples (slice 5) ─────────────────────────────

describe("restApiAdapter.discoverColumnsWithSamples", () => {
  let originalFetch: typeof globalThis.fetch;
  let fetchMock: jest.Mock<typeof globalThis.fetch>;

  function okResponse(body: unknown, headers: Record<string, string> = {}) {
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json", ...headers },
    });
  }

  function withEndpoint() {
    findByInstanceMock.mockResolvedValue([
      {
        entity: {
          id: "ent-users",
          key: "users",
          label: "Users",
          connectorInstanceId: INSTANCE.id,
        },
        config: {
          path: "/users",
          method: "GET",
          recordsPath: "",
          idField: "id",
          ...NONE_PAGINATION,
        },
      },
    ]);
  }

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    fetchMock = jest.fn<typeof globalThis.fetch>();
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("returns heuristic columns + suggestions when the classifier is wired", async () => {
    withEndpoint();
    fetchMock.mockResolvedValueOnce(
      okResponse(
        Array.from({ length: 10 }, (_, i) => ({
          id: `u${i}`,
          name: `User ${i}`,
        }))
      )
    );
    configureRestApiAdapterDeps({
      cache: new ProbeCache(),
      classifier: createStubClassifier([
        {
          sourceField: "id",
          columnDefinitionId: "cd-id",
          suggestedNormalizedKey: "user_id",
          suggestedSemanticType: "string",
          confidence: 0.9,
          rationale: "ID-shaped",
        },
        {
          sourceField: "name",
          columnDefinitionId: "cd-name",
          suggestedNormalizedKey: "user_name",
          suggestedSemanticType: "string",
          confidence: 0.7,
          rationale: "Name-shaped",
        },
      ]),
    });

    const result = await restApiAdapter.discoverColumnsWithSamples(
      INSTANCE,
      "users",
      { permissions: ALL_PERMISSIONS }
    );

    expect(result.source).toBe("live");
    expect(result.degradation).toBeNull();
    expect(result.recordsScanned).toBe(10);
    expect(result.columns).toHaveLength(2);
    const byKey = Object.fromEntries(result.columns.map((c) => [c.key, c]));
    expect(byKey.id.suggestion?.suggestedNormalizedKey).toBe("user_id");
    expect(byKey.name.suggestion?.suggestedNormalizedKey).toBe("user_name");
  });

  it("drops a suggested column definition outside the caller's catalog (#838)", async () => {
    withEndpoint();
    fetchMock.mockResolvedValueOnce(okResponse([{ id: "a", email: "x@y" }]));
    findColumnDefinitionsMock.mockResolvedValue([
      {
        id: "cd-email",
        label: "Email",
        key: "email",
        description: null,
        type: "string",
      },
    ]);
    configureRestApiAdapterDeps({
      cache: new ProbeCache(),
      classifier: createStubClassifier([
        {
          sourceField: "id",
          columnDefinitionId: "cd-made-up",
          suggestedNormalizedKey: "id",
          suggestedSemanticType: "string",
          confidence: 0.8,
          rationale: "not in the catalog",
        },
        {
          sourceField: "email",
          columnDefinitionId: "cd-email",
          suggestedNormalizedKey: "email",
          suggestedSemanticType: "string",
          confidence: 0.9,
          rationale: "in the catalog",
        },
      ]),
    });

    const result = await restApiAdapter.discoverColumnsWithSamples(
      INSTANCE,
      "users",
      { permissions: ALL_PERMISSIONS }
    );

    const byKey = Object.fromEntries(result.columns.map((c) => [c.key, c]));
    expect(byKey.id.suggestion?.columnDefinitionId).toBeNull();
    expect(byKey.id.suggestion?.suggestedNormalizedKey).toBe("id");
    expect(byKey.email.suggestion?.columnDefinitionId).toBe("cd-email");
  });

  it("marks degradation: 'llm-disabled' when no classifier is wired", async () => {
    withEndpoint();
    fetchMock.mockResolvedValueOnce(okResponse([{ id: "a" }, { id: "b" }]));
    configureRestApiAdapterDeps({
      cache: new ProbeCache(),
      classifier: null,
    });

    const result = await restApiAdapter.discoverColumnsWithSamples(
      INSTANCE,
      "users",
      { permissions: ALL_PERMISSIONS }
    );

    expect(result.degradation).toBe("llm-disabled");
    expect(result.columns[0].suggestion).toBeUndefined();
    expect(result.models).toEqual([]);
  });

  it("marks degradation: 'llm-failed' when the classifier throws (heuristic columns still returned)", async () => {
    withEndpoint();
    fetchMock.mockResolvedValueOnce(okResponse([{ id: "a" }]));
    configureRestApiAdapterDeps({
      cache: new ProbeCache(),
      classifier: createThrowingClassifier("network-error", "boom"),
    });

    const result = await restApiAdapter.discoverColumnsWithSamples(
      INSTANCE,
      "users",
      { permissions: ALL_PERMISSIONS }
    );

    expect(result.degradation).toBe("llm-failed");
    // #1180: a failed matcher names no model, so the step shows no label.
    expect(result.models).toEqual([]);
    expect(result.columns).toHaveLength(1);
    expect(result.columns[0].key).toBe("id");
    expect(result.columns[0].suggestion).toBeUndefined();
  });

  it("drops classifications for unknown sourceFields (hallucinations)", async () => {
    withEndpoint();
    fetchMock.mockResolvedValueOnce(okResponse([{ id: "a", email: "x@y" }]));
    configureRestApiAdapterDeps({
      cache: new ProbeCache(),
      classifier: createStubClassifier([
        {
          sourceField: "id",
          columnDefinitionId: null,
          suggestedNormalizedKey: "id",
          suggestedSemanticType: "string",
          confidence: 0.5,
          rationale: "ok",
        },
        {
          sourceField: "not-a-field",
          columnDefinitionId: null,
          suggestedNormalizedKey: "nope",
          suggestedSemanticType: "string",
          confidence: 0.9,
          rationale: "hallucination",
        },
      ]),
    });

    const result = await restApiAdapter.discoverColumnsWithSamples(
      INSTANCE,
      "users",
      { permissions: ALL_PERMISSIONS }
    );

    expect(
      result.columns.find((c) => c.key === "id")?.suggestion
    ).toBeDefined();
    expect(
      result.columns.find((c) => c.key === "email")?.suggestion
    ).toBeUndefined();
    // The hallucinated sourceField doesn't appear as a column either.
    expect(result.columns.map((c) => c.key).sort()).toEqual(["email", "id"]);
  });

  it("tells the classifier which org the probe serves (#1172)", async () => {
    withEndpoint();
    fetchMock.mockResolvedValueOnce(okResponse([{ id: "a" }]));
    const stub = jest.fn(async () => NO_SUGGESTIONS);
    configureRestApiAdapterDeps({
      cache: new ProbeCache(),
      classifier: { classify: stub as never },
    });

    await restApiAdapter.discoverColumnsWithSamples(INSTANCE, "users", {
      permissions: ALL_PERMISSIONS,
    });

    expect(stub).toHaveBeenCalledWith(expect.any(Array), expect.any(Array), {
      organizationId: "org-1",
    });
  });

  it("serves the second call from cache (no second fetch, no second classifier call)", async () => {
    withEndpoint();
    fetchMock.mockResolvedValueOnce(okResponse([{ id: "a" }]));
    const stub = jest.fn(async () => ({
      classifications: [
        {
          sourceField: "id",
          columnDefinitionId: null,
          suggestedNormalizedKey: "id",
          suggestedSemanticType: "string" as const,
          confidence: 0.5,
          rationale: "ok",
        },
      ],
      models: [CLASSIFIER_MODEL],
    }));
    configureRestApiAdapterDeps({
      cache: new ProbeCache(),
      classifier: { classify: stub as never },
    });

    const first = await restApiAdapter.discoverColumnsWithSamples(
      INSTANCE,
      "users",
      { permissions: ALL_PERMISSIONS }
    );
    const second = await restApiAdapter.discoverColumnsWithSamples(
      INSTANCE,
      "users",
      { permissions: ALL_PERMISSIONS }
    );

    expect(first.source).toBe("live");
    expect(second.source).toBe("cache");
    // #1180: the matcher's models, kept with the cached result.
    expect(first.models).toEqual([CLASSIFIER_MODEL]);
    expect(second.models).toEqual([CLASSIFIER_MODEL]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(stub).toHaveBeenCalledTimes(1);
  });

  it("re-probes both layers when forceRefresh is true", async () => {
    withEndpoint();
    fetchMock
      .mockResolvedValueOnce(okResponse([{ id: "a" }]))
      .mockResolvedValueOnce(okResponse([{ id: "b" }]));
    const stub = jest.fn(async () => NO_SUGGESTIONS);
    configureRestApiAdapterDeps({
      cache: new ProbeCache(),
      classifier: { classify: stub as never },
    });

    await restApiAdapter.discoverColumnsWithSamples(INSTANCE, "users", {
      permissions: ALL_PERMISSIONS,
    });
    await restApiAdapter.discoverColumnsWithSamples(INSTANCE, "users", {
      forceRefresh: true,
      permissions: ALL_PERMISSIONS,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(stub).toHaveBeenCalledTimes(2);
  });

  it("returns no columns and skips the classifier when records are empty", async () => {
    withEndpoint();
    fetchMock.mockResolvedValueOnce(okResponse([]));
    const stub = jest.fn(async () => NO_SUGGESTIONS);
    configureRestApiAdapterDeps({
      cache: new ProbeCache(),
      classifier: { classify: stub as never },
    });

    const result = await restApiAdapter.discoverColumnsWithSamples(
      INSTANCE,
      "users",
      { permissions: ALL_PERMISSIONS }
    );

    expect(result.columns).toEqual([]);
    expect(result.degradation).toBeNull();
    expect(stub).not.toHaveBeenCalled();
    expect(result.models).toEqual([]);
  });

  it("propagates REST_API_AUTH_FAILED on 401 without populating the cache or calling the classifier", async () => {
    withEndpoint();
    fetchMock.mockResolvedValueOnce(
      new Response("nope", {
        status: 401,
        headers: { "content-type": "text/plain" },
      })
    );
    const stub = jest.fn(async () => NO_SUGGESTIONS);
    const cache = new ProbeCache<never>();
    configureRestApiAdapterDeps({
      cache: cache as never,
      classifier: { classify: stub as never },
    });

    await expect(
      restApiAdapter.discoverColumnsWithSamples(
        {
          ...INSTANCE,
          config: {
            baseUrl: "https://api.example.com",
            auth: { mode: "bearer" },
          },
          credentials: { mode: "bearer", token: "tok" } as never,
        },
        "users",
        { permissions: ALL_PERMISSIONS }
      )
    ).rejects.toMatchObject({ code: ApiCode.REST_API_AUTH_FAILED });

    expect(stub).not.toHaveBeenCalled();
    expect(cache.size()).toBe(0);
  });

  it("slices to MAX_RECORDS_SCANNED (25) before running the heuristic", async () => {
    withEndpoint();
    // 100 records — heuristic should run over 25.
    fetchMock.mockResolvedValueOnce(
      okResponse(Array.from({ length: 100 }, (_, i) => ({ id: `u${i}` })))
    );
    configureRestApiAdapterDeps({
      cache: new ProbeCache(),
      classifier: null,
    });

    const result = await restApiAdapter.discoverColumnsWithSamples(
      INSTANCE,
      "users",
      { permissions: ALL_PERMISSIONS }
    );

    expect(result.recordsScanned).toBe(25);
  });

  it("returns 404 REST_API_ENDPOINT_NOT_FOUND when the entity key isn't configured", async () => {
    findByInstanceMock.mockResolvedValueOnce([]);
    configureRestApiAdapterDeps({
      cache: new ProbeCache(),
      classifier: null,
    });

    await expect(
      restApiAdapter.discoverColumnsWithSamples(INSTANCE, "missing", {
        permissions: ALL_PERMISSIONS,
      })
    ).rejects.toMatchObject({ code: ApiCode.REST_API_ENDPOINT_NOT_FOUND });
  });

  // ── transform-bearing endpoints (slice 5) ────────────────────────

  function withTransformEndpoint(transform: string) {
    findByInstanceMock.mockResolvedValue([
      {
        entity: {
          id: "ent-users",
          key: "users",
          label: "Users",
          connectorInstanceId: INSTANCE.id,
        },
        config: {
          path: "/users",
          method: "GET",
          recordsPath: "",
          transform,
          idField: "id",
          ...NONE_PAGINATION,
        },
      },
    ]);
  }

  it("extracts records via transform when set (basic recordsPath-equivalent)", async () => {
    withTransformEndpoint("data.items");
    fetchMock.mockResolvedValueOnce(
      okResponse({
        data: {
          items: [
            { id: "a", name: "Alice" },
            { id: "b", name: "Bob" },
          ],
        },
      })
    );
    configureRestApiAdapterDeps({
      cache: new ProbeCache(),
      classifier: null,
    });

    const result = await restApiAdapter.discoverColumnsWithSamples(
      INSTANCE,
      "users",
      { permissions: ALL_PERMISSIONS }
    );
    expect(result.degradation).toBe("llm-disabled");
    expect(result.recordsScanned).toBe(2);
    expect(result.columns.map((c) => c.key).sort()).toEqual(["id", "name"]);
  });

  it("flattens nested records via transform projection so the classifier sees flat candidates", async () => {
    withTransformEndpoint(
      'data.{ "id": id, "user_name": user.name, "user_email": user.email }'
    );
    fetchMock.mockResolvedValueOnce(
      okResponse({
        data: [
          { id: 1, user: { name: "Ada", email: "ada@x.test" } },
          { id: 2, user: { name: "Grace", email: "grace@x.test" } },
        ],
      })
    );
    const classifyMock = jest
      .fn<(candidates: unknown[], catalog: unknown) => Promise<unknown>>()
      .mockResolvedValue(NO_SUGGESTIONS);
    configureRestApiAdapterDeps({
      cache: new ProbeCache(),
      classifier: { classify: classifyMock as never },
    });

    const result = await restApiAdapter.discoverColumnsWithSamples(
      INSTANCE,
      "users",
      { permissions: ALL_PERMISSIONS }
    );
    expect(result.recordsScanned).toBe(2);
    expect(result.columns.map((c) => c.key).sort()).toEqual([
      "id",
      "user_email",
      "user_name",
    ]);
    // Classifier saw the flat candidate set, not the nested original shape.
    expect(classifyMock).toHaveBeenCalledTimes(1);
    const candidates = classifyMock.mock.calls[0][0] as unknown as Array<{
      sourceField: string;
    }>;
    expect(candidates.map((c) => c.sourceField).sort()).toEqual([
      "id",
      "user_email",
      "user_name",
    ]);
  });

  it("returns degradation 'transform-failed' + transformError on a parse error", async () => {
    withTransformEndpoint("data.{ unclosed");
    fetchMock.mockResolvedValueOnce(okResponse({ data: [{ id: 1 }] }));
    configureRestApiAdapterDeps({
      cache: new ProbeCache(),
      classifier: null,
    });

    const result = await restApiAdapter.discoverColumnsWithSamples(
      INSTANCE,
      "users",
      { permissions: ALL_PERMISSIONS }
    );
    expect(result.degradation).toBe("transform-failed");
    expect(result.recordsScanned).toBe(0);
    expect(result.columns).toEqual([]);
    expect(result.transformError?.kind).toBe("parse");
    expect(result.transformError?.message).toBeTruthy();
  });

  it("returns degradation 'transform-failed' on a runtime error", async () => {
    withTransformEndpoint("$undefinedFn(items)");
    fetchMock.mockResolvedValueOnce(okResponse({ items: [1, 2, 3] }));
    configureRestApiAdapterDeps({
      cache: new ProbeCache(),
      classifier: null,
    });

    const result = await restApiAdapter.discoverColumnsWithSamples(
      INSTANCE,
      "users",
      { permissions: ALL_PERMISSIONS }
    );
    expect(result.degradation).toBe("transform-failed");
    expect(result.recordsScanned).toBe(0);
    expect(result.transformError?.kind).toBe("runtime");
  });

  it("treats an empty transform result as a valid 0-record probe (no degradation)", async () => {
    withTransformEndpoint("data[active = true]");
    fetchMock.mockResolvedValueOnce(
      okResponse({ data: [{ id: 1, active: false }] })
    );
    configureRestApiAdapterDeps({
      cache: new ProbeCache(),
      classifier: null,
    });

    const result = await restApiAdapter.discoverColumnsWithSamples(
      INSTANCE,
      "users",
      { permissions: ALL_PERMISSIONS }
    );
    expect(result.recordsScanned).toBe(0);
    expect(result.columns).toEqual([]);
    expect(result.degradation).toBeNull();
  });
});

// ── probeEndpointDraft (slice 6) ─────────────────────────────────────

describe("restApiAdapter.probeEndpointDraft", () => {
  let originalFetch: typeof globalThis.fetch;
  let fetchMock: jest.Mock<typeof globalThis.fetch>;

  const ORG_ID = "org-1";

  function okResponse(body: unknown, headers: Record<string, string> = {}) {
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json", ...headers },
    });
  }

  const baseBody = {
    baseUrl: "https://api.example.com",
    auth: { mode: "none" as const },
    credentials: null,
    endpoint: {
      path: "/users",
      method: "GET" as const,
      recordsPath: "",
      idField: "id",
      pagination: { strategy: "none" as const },
    },
  };

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    fetchMock = jest.fn<typeof globalThis.fetch>();
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("returns DiscoverColumnsResult from a draft body — no DB lookup", async () => {
    fetchMock.mockResolvedValueOnce(
      okResponse([
        { id: "a", name: "Alice" },
        { id: "b", name: "Bob" },
      ])
    );
    configureRestApiAdapterDeps({
      cache: new ProbeCache(),
      classifier: null,
    });

    const result = await restApiAdapter.probeEndpointDraft(
      ORG_ID,
      baseBody,
      ALL_PERMISSIONS
    );

    expect(result.source).toBe("live");
    expect(result.recordsScanned).toBe(2);
    expect(result.columns.map((c) => c.key).sort()).toEqual(["id", "name"]);
    // The findByInstance DB mock must NOT have been called — the
    // pre-commit path does not touch the DB.
    expect(findByInstanceMock).not.toHaveBeenCalled();
  });

  // #810: a sync strips U+0000 before storing (#805's toStorableRecord), so
  // the probe infers from stripped records too: samples, keys and what the
  // classifier sees all match what lands in entity_records.
  it("strips U+0000 from sampled values before inference", async () => {
    fetchMock.mockResolvedValueOnce(
      okResponse([
        { id: "a", name: "Al\u0000ice" },
        { id: "b\u0000", name: "Bob" },
      ])
    );
    configureRestApiAdapterDeps({ cache: new ProbeCache(), classifier: null });

    const result = await restApiAdapter.probeEndpointDraft(
      ORG_ID,
      baseBody,
      ALL_PERMISSIONS
    );

    const byKey = new Map(result.columns.map((c) => [c.key, c]));
    expect(byKey.get("name")?.samples).toEqual(["Alice", "Bob"]);
    expect(byKey.get("id")?.samples).toEqual(["a", "b"]);
    expect(JSON.stringify(result.columns)).not.toContain("\\u0000");
  });

  it("strips U+0000 from upstream keys, so the column is the key a sync stores", async () => {
    fetchMock.mockResolvedValueOnce(
      okResponse([{ id: "a", "na\u0000me": "x" }])
    );
    configureRestApiAdapterDeps({ cache: new ProbeCache(), classifier: null });

    const result = await restApiAdapter.probeEndpointDraft(
      ORG_ID,
      baseBody,
      ALL_PERMISSIONS
    );

    const name = result.columns.find((c) => c.key === "name");
    expect(name).toMatchObject({ key: "name", sourceField: "name" });
    expect(result.columns.map((c) => c.key).sort()).toEqual(["id", "name"]);
  });

  // A key that collides with an existing one once stripped resolves the way
  // a sync's stripNulDeep does: the later key wins.
  it("resolves a stripped key colliding with an existing key the way a sync does", async () => {
    fetchMock.mockResolvedValueOnce(
      okResponse([{ id: "a", "na\u0000me": "first", name: "second" }])
    );
    configureRestApiAdapterDeps({ cache: new ProbeCache(), classifier: null });

    const result = await restApiAdapter.probeEndpointDraft(
      ORG_ID,
      baseBody,
      ALL_PERMISSIONS
    );

    expect(result.columns.map((c) => c.key).sort()).toEqual(["id", "name"]);
    expect(result.columns.find((c) => c.key === "name")?.samples).toEqual([
      "second",
    ]);
  });

  it("never sends a U+0000 to the column classifier", async () => {
    fetchMock.mockResolvedValueOnce(
      okResponse([{ id: "a", "na\u0000me": "Al\u0000ice" }])
    );
    const classify = jest.fn(async () => NO_SUGGESTIONS);
    configureRestApiAdapterDeps({
      cache: new ProbeCache(),
      classifier: { classify: classify as never },
    });

    await restApiAdapter.probeEndpointDraft(ORG_ID, baseBody, ALL_PERMISSIONS);

    expect(classify).toHaveBeenCalledTimes(1);
    const [candidates] = classify.mock.calls[0] as unknown as [unknown[]];
    expect(JSON.stringify(candidates)).not.toContain("\\u0000");
    expect(candidates).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sourceField: "name", samples: ["Alice"] }),
      ])
    );
  });

  it("surfaces transform failures as degradation: 'transform-failed'", async () => {
    fetchMock.mockResolvedValueOnce(okResponse({ data: [{ id: 1 }] }));
    configureRestApiAdapterDeps({
      cache: new ProbeCache(),
      classifier: null,
    });

    const result = await restApiAdapter.probeEndpointDraft(
      ORG_ID,
      {
        ...baseBody,
        endpoint: { ...baseBody.endpoint, transform: "data.{ unclosed" },
      },
      ALL_PERMISSIONS
    );

    expect(result.degradation).toBe("transform-failed");
    expect(result.recordsScanned).toBe(0);
    expect(result.transformError?.kind).toBe("parse");
  });

  it("hits the cache on a second identical call (cache key = probeInputHash)", async () => {
    fetchMock.mockResolvedValueOnce(okResponse([{ id: "a" }]));
    const cache = new ProbeCache<never>();
    configureRestApiAdapterDeps({ cache: cache as never, classifier: null });

    const first = await restApiAdapter.probeEndpointDraft(
      ORG_ID,
      baseBody,
      ALL_PERMISSIONS
    );
    const second = await restApiAdapter.probeEndpointDraft(
      ORG_ID,
      baseBody,
      ALL_PERMISSIONS
    );

    expect(first.source).toBe("live");
    expect(second.source).toBe("cache");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  describe("column-definition catalog (#834)", () => {
    const CATALOG = [
      {
        id: "cd-sys",
        label: "Email",
        key: "email",
        description: null,
        type: "string",
        createdBy: "SYS",
      },
      {
        id: "cd-own",
        label: "Secret",
        key: "secret",
        description: null,
        type: "string",
        createdBy: "OWNER",
      },
    ];
    /** Reads only the system-created column definition. */
    const SYSTEM_ONLY = {
      can: (_action: string, object?: { createdBy?: string }) =>
        object?.createdBy === "SYS",
    } as unknown as PermissionSet;

    it("offers the classifier only the column definitions the caller can read", async () => {
      findColumnDefinitionsMock.mockResolvedValue(CATALOG);
      fetchMock.mockResolvedValueOnce(okResponse([{ id: "a", email: "x" }]));
      const classify = jest.fn(async () => NO_SUGGESTIONS);
      configureRestApiAdapterDeps({
        cache: new ProbeCache(),
        classifier: { classify: classify as never },
      });

      await restApiAdapter.probeEndpointDraft(ORG_ID, baseBody, SYSTEM_ONLY);

      const [, catalog] = classify.mock.calls[0] as unknown as [
        unknown,
        Array<{ id: string }>,
      ];
      expect(catalog.map((c) => c.id)).toEqual(["cd-sys"]);
    });

    it("doesn't serve a result cached for one catalog to a caller who reads a different one", async () => {
      findColumnDefinitionsMock.mockResolvedValue(CATALOG);
      fetchMock
        .mockResolvedValueOnce(okResponse([{ id: "a" }]))
        .mockResolvedValueOnce(okResponse([{ id: "a" }]));
      configureRestApiAdapterDeps({
        cache: new ProbeCache(),
        classifier: null,
      });

      const owner = await restApiAdapter.probeEndpointDraft(
        ORG_ID,
        baseBody,
        ALL_PERMISSIONS
      );
      const member = await restApiAdapter.probeEndpointDraft(
        ORG_ID,
        baseBody,
        SYSTEM_ONLY
      );
      const memberAgain = await restApiAdapter.probeEndpointDraft(
        ORG_ID,
        baseBody,
        SYSTEM_ONLY
      );

      expect([owner.source, member.source, memberAgain.source]).toEqual([
        "live",
        "live",
        "cache",
      ]);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });

  it("misses the cache when a probe-relevant field changes", async () => {
    fetchMock
      .mockResolvedValueOnce(okResponse([{ id: "a" }]))
      .mockResolvedValueOnce(okResponse([{ id: "b" }]));
    configureRestApiAdapterDeps({ cache: new ProbeCache(), classifier: null });

    await restApiAdapter.probeEndpointDraft(ORG_ID, baseBody, ALL_PERMISSIONS);
    await restApiAdapter.probeEndpointDraft(
      ORG_ID,
      {
        ...baseBody,
        endpoint: { ...baseBody.endpoint, path: "/admins" },
      },
      ALL_PERMISSIONS
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("forceRefresh: true bypasses the cache and re-fires", async () => {
    fetchMock
      .mockResolvedValueOnce(okResponse([{ id: "a" }]))
      .mockResolvedValueOnce(okResponse([{ id: "a" }]));
    configureRestApiAdapterDeps({ cache: new ProbeCache(), classifier: null });

    await restApiAdapter.probeEndpointDraft(ORG_ID, baseBody, ALL_PERMISSIONS);
    await restApiAdapter.probeEndpointDraft(
      ORG_ID,
      {
        ...baseBody,
        forceRefresh: true,
      },
      ALL_PERMISSIONS
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("scopes the cache key to organizationId (no cross-org collisions)", async () => {
    fetchMock
      .mockResolvedValueOnce(okResponse([{ id: "a" }]))
      .mockResolvedValueOnce(okResponse([{ id: "b" }]));
    configureRestApiAdapterDeps({ cache: new ProbeCache(), classifier: null });

    await restApiAdapter.probeEndpointDraft("org-1", baseBody, ALL_PERMISSIONS);
    await restApiAdapter.probeEndpointDraft("org-2", baseBody, ALL_PERMISSIONS);

    // Two different orgs with identical bodies — both fire.
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

// ── previewEndpointPage ──────────────────────────────────────────────

describe("restApiAdapter.previewEndpointPage", () => {
  let originalFetch: typeof globalThis.fetch;
  let fetchMock: jest.Mock<typeof globalThis.fetch>;

  const ORG_ID = "org-1";

  function okResponse(body: unknown) {
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }

  const baseBody = {
    baseUrl: "https://api.example.com",
    auth: { mode: "none" as const },
    credentials: null,
    endpoint: {
      path: "/users",
      method: "GET" as const,
      recordsPath: "",
      idField: "id",
      pagination: { strategy: "none" as const },
    },
  };

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    fetchMock = jest.fn<typeof globalThis.fetch>();
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
    configureRestApiAdapterDeps({ cache: new ProbeCache(), classifier: null });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("returns the raw page-1 body verbatim when under the size cap", async () => {
    const payload = { data: [{ id: "a" }, { id: "b" }] };
    fetchMock.mockResolvedValueOnce(okResponse(payload));

    const result = await restApiAdapter.previewEndpointPage(ORG_ID, baseBody);

    expect(result.body).toEqual(payload);
    expect(result.status).toBe(200);
    expect(result.truncated).toBe(false);
    expect(result.headers["content-type"]).toMatch(/application\/json/);
  });

  // #810: the Preview pane feeds the records-path / transform feedback and
  // the Suggest request, so it shows the body a sync would store.
  it("returns the body with U+0000 stripped", async () => {
    fetchMock.mockResolvedValueOnce(
      okResponse({ data: [{ id: "a", "na\u0000me": "Al\u0000ice" }] })
    );

    const result = await restApiAdapter.previewEndpointPage(ORG_ID, baseBody);

    expect(result.body).toEqual({ data: [{ id: "a", name: "Alice" }] });
  });

  it("sets truncated:true when the upstream body exceeds the 256 KB cap", async () => {
    // 6,000 × ~50-byte records ≈ 300 KB serialized — comfortably past the cap.
    const big = {
      data: Array.from({ length: 6000 }, (_, i) => ({
        id: `r-${i}`,
        note: "x".repeat(40),
      })),
    };
    fetchMock.mockResolvedValueOnce(okResponse(big));

    const result = await restApiAdapter.previewEndpointPage(ORG_ID, baseBody);

    expect(result.truncated).toBe(true);
    // Structural truncation: the body must remain a structured object
    // (NOT a serialized string prefix) so the UI's PreviewPaneUI
    // renders it as JSON, not as a quote-escaped string.
    expect(typeof result.body).toBe("object");
    expect(result.body).not.toBeNull();
    expect(Array.isArray(result.body)).toBe(false);
    // The top-level `data` array gets sliced — only the first N
    // records survive, plus a marker indicating truncation.
    const body = result.body as { data: unknown[] };
    expect(Array.isArray(body.data)).toBe(true);
    expect(body.data.length).toBeLessThan(6000);
  });

  it("keeps top-level arrays as arrays after structural truncation", async () => {
    // Some upstreams (ArcGIS-style query endpoints) return an array at
    // the top level. Make sure structural truncation produces an array,
    // not an object.
    const bigArray = Array.from({ length: 6000 }, (_, i) => ({
      id: `r-${i}`,
      note: "x".repeat(40),
    }));
    fetchMock.mockResolvedValueOnce(okResponse(bigArray));

    const result = await restApiAdapter.previewEndpointPage(ORG_ID, baseBody);

    expect(result.truncated).toBe(true);
    expect(Array.isArray(result.body)).toBe(true);
    expect((result.body as unknown[]).length).toBeLessThan(6000);
  });

  it("hits the upstream URL via fetch (no DB lookup, no probe-cache write)", async () => {
    fetchMock.mockResolvedValueOnce(okResponse({ ok: true }));

    await restApiAdapter.previewEndpointPage(ORG_ID, baseBody);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(findByInstanceMock).not.toHaveBeenCalled();
    const url = fetchMock.mock.calls[0]?.[0];
    expect(typeof url === "string" ? url : url?.toString()).toContain("/users");
  });

  it("propagates upstream auth failures as REST_API_AUTH_FAILED", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response("nope", {
        status: 401,
        headers: { "content-type": "text/plain" },
      })
    );

    await expect(
      restApiAdapter.previewEndpointPage(ORG_ID, {
        ...baseBody,
        auth: { mode: "bearer" },
        credentials: { mode: "bearer", token: "tok" },
      })
    ).rejects.toMatchObject({ code: ApiCode.REST_API_AUTH_FAILED });
  });

  it("returns the raw body even when transform is malformed (errors surface client-side)", async () => {
    fetchMock.mockResolvedValueOnce(okResponse({ data: [{ id: 1 }] }));

    const result = await restApiAdapter.previewEndpointPage(ORG_ID, {
      ...baseBody,
      endpoint: { ...baseBody.endpoint, transform: "data.{ unclosed" },
    });

    // Server-side transform application is deliberately skipped for
    // preview — the client renders the warning inline. The raw body
    // still flows through so the user can see what they're working
    // against.
    expect(result.body).toEqual({ data: [{ id: 1 }] });
    expect(result.truncated).toBe(false);
  });

  it("returns the raw body even when recordsPath doesn't resolve to an array", async () => {
    fetchMock.mockResolvedValueOnce(
      okResponse({ data: { items: "string-not-array" } })
    );

    const result = await restApiAdapter.previewEndpointPage(ORG_ID, {
      ...baseBody,
      endpoint: { ...baseBody.endpoint, recordsPath: "data.items" },
    });

    expect(result.body).toEqual({ data: { items: "string-not-array" } });
  });
});

// ── discoverColumns (the slim DiscoveredColumn[] view) ──────────────

describe("restApiAdapter.discoverColumns", () => {
  let originalFetch: typeof globalThis.fetch;
  let fetchMock: jest.Mock<typeof globalThis.fetch>;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    fetchMock = jest.fn<typeof globalThis.fetch>();
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("returns DiscoveredColumn[] (no samples or suggestions) derived from the rich method", async () => {
    findByInstanceMock.mockResolvedValueOnce([
      {
        entity: {
          id: "ent-users",
          key: "users",
          label: "Users",
          connectorInstanceId: INSTANCE.id,
        },
        config: {
          path: "/users",
          method: "GET",
          recordsPath: "",
          idField: "id",
          ...NONE_PAGINATION,
        },
      },
    ]);
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify([{ id: "a", name: "Alice" }]), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    );
    configureRestApiAdapterDeps({
      cache: new ProbeCache(),
      classifier: null,
    });

    const cols = await restApiAdapter.discoverColumns(INSTANCE, "users");
    expect(cols).toEqual([
      { key: "id", label: "id", type: "string", required: true },
      { key: "name", label: "name", type: "string", required: true },
    ]);
  });
});

// ── Slice 4: streaming branch wiring ──────────────────────────────────

describe("isStreamingEligible — eligibility matrix", () => {
  type Endpoint = Parameters<typeof isStreamingEligible>[0];

  const make = (pagination: string, transform: string | null): Endpoint =>
    ({
      entity: { id: "e1" },
      config: { pagination, transform, recordsPath: "items" },
    }) as unknown as Endpoint;

  const cases: Array<[string, string | null, boolean]> = [
    ["none", "", true],
    ["none", null, true],
    ["none", "   ", true],
    ["none", "$.items", false],
    ["pageOffset", "", false],
    ["pageOffset", "$.items", false],
    ["cursor", "", false],
    ["cursor", "$.items", false],
    ["linkHeader", "", false],
    ["linkBody", "", false],
  ];

  it.each(cases)(
    "pagination=%s transform=%j → %s",
    (pagination, transform, expected) => {
      expect(isStreamingEligible(make(pagination, transform))).toBe(expected);
    }
  );

  it("a GraphQL endpoint is never streamed: its errors check needs the whole body (#1164)", () => {
    const endpoint = make("none", "") as unknown as {
      config: Record<string, unknown>;
    };
    endpoint.config.method = "GRAPHQL";
    expect(isStreamingEligible(endpoint as never)).toBe(false);
  });
});

describe("restApiAdapter.syncInstance — streaming branch", () => {
  let originalFetch: typeof globalThis.fetch;
  let fetchMock: jest.Mock<typeof globalThis.fetch>;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    fetchMock = jest.fn<typeof globalThis.fetch>();
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
    bulkUpdateSyncedAtMock.mockResolvedValue(0);
    softDeleteBeforeWatermarkMock.mockResolvedValue([]);
    updateInstanceMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("case 15: streams records under the configured recordsPath and upserts each one", async () => {
    findByInstanceMock.mockResolvedValue([
      {
        entity: { id: "e-items", key: "items", label: "Items" },
        config: {
          path: "/items",
          method: "GET",
          recordsPath: "data.items",
          idField: "id",
          ...NONE_PAGINATION,
        },
      },
    ]);
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: { items: [{ id: "a" }, { id: "b" }, { id: "c" }] },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    );

    const result = await restApiAdapter.syncInstance!(INSTANCE, "u1");

    // Three records → three upserts (none had a prior; all created).
    expect(recordsWritten()).toBe(3);
    expect(result.recordCounts).toEqual({
      created: 3,
      updated: 0,
      unchanged: 0,
      repeated: 0,
      deleted: 0,
    });
    // One outbound HTTP request — single-shot streaming page.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  // #805: U+0000 stripped from records reaches the sync result as a count.
  it("reports the records' NUL-stripped count on the result, and omits it when clean", async () => {
    findByInstanceMock.mockResolvedValue([
      {
        entity: { id: "e-items", key: "items", label: "Items" },
        config: {
          path: "/items",
          method: "GET",
          recordsPath: "data.items",
          idField: "id",
          ...NONE_PAGINATION,
        },
      },
    ]);
    const body = (items: unknown[]) =>
      new Response(JSON.stringify({ data: { items } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });

    fetchMock.mockResolvedValueOnce(
      body([
        { id: "a", name: "x\u0000" },
        { id: "b\u0000", name: "y" },
      ])
    );
    const dirty = await restApiAdapter.syncInstance!(INSTANCE, "u1");
    expect(dirty.nulStrippedValues).toBe(2);

    fetchMock.mockResolvedValueOnce(body([{ id: "a", name: "x" }]));
    const clean = await restApiAdapter.syncInstance!(INSTANCE, "u1");
    expect(clean).not.toHaveProperty("nulStrippedValues");
  });

  // #458: a single streamed page used to report exactly twice (stream start
  // + drain), so a 400K-record stream showed no motion at all. The stream
  // loop now reports cumulative records at least every 1,000 and once after
  // the drain.
  it("reports processed at least every 1,000 records during a stream and once after drain (#458)", async () => {
    const RECORDS = 2500;
    findByInstanceMock.mockResolvedValue([
      {
        entity: { id: "e-big", key: "items", label: "Items" },
        config: {
          path: "/items",
          method: "GET",
          recordsPath: "items",
          idField: "id",
          ...NONE_PAGINATION,
        },
      },
    ]);
    const items = Array.from({ length: RECORDS }, (_, i) => ({ id: `r${i}` }));
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ items }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    );

    const progress = jest.fn<(update: SyncProgressUpdate) => void>();
    await restApiAdapter.syncInstance!(INSTANCE, "u1", { progress });

    const processed = progress.mock.calls
      .map((c) => c[0].processed)
      .filter((p): p is number => p != null);
    // Intermediate reports fired mid-stream, not just at the end.
    expect(processed).toContain(1000);
    expect(processed).toContain(2000);
    // The drain report carries the full count.
    expect(processed[processed.length - 1]).toBe(RECORDS);
  });

  it("case 16: non-eligible endpoint (cursor pagination) falls through to the buffered iterator path", async () => {
    findByInstanceMock.mockResolvedValue([
      {
        entity: { id: "e-cursor", key: "items", label: "Items" },
        config: {
          path: "/items",
          method: "GET",
          recordsPath: "items",
          idField: "id",
          pagination: "cursor",
          paginationConfig: {
            cursorParam: "cursor",
            cursorPlacement: "query",
            cursorResponsePath: "meta.next",
          },
        },
      },
    ]);
    // Two pages — the iterator follows `meta.next` until it resolves empty.
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ items: [{ id: "a" }], meta: { next: "c2" } }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ items: [{ id: "b" }], meta: { next: "" } }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      );

    const result = await restApiAdapter.syncInstance!(INSTANCE, "u1");

    expect(fetchMock).toHaveBeenCalledTimes(2);
    // Second request carries the cursor from page 1's response — only
    // possible if we routed through the iterator (cursor) path.
    const [page2Url] = fetchMock.mock.calls[1]!;
    expect(new URL(page2Url as string).searchParams.get("cursor")).toBe("c2");
    expect(result.recordCounts.created).toBe(2);
  });

  it("case 16b: non-eligible endpoint (transform set) falls through to the buffered path", async () => {
    findByInstanceMock.mockResolvedValue([
      {
        entity: { id: "e-tx", key: "items", label: "Items" },
        config: {
          path: "/items",
          method: "GET",
          recordsPath: "",
          transform: "data.items.{ id: id }",
          idField: "id",
          ...NONE_PAGINATION,
        },
      },
    ]);
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ data: { items: [{ id: "a" }, { id: "b" }] } }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    );

    const result = await restApiAdapter.syncInstance!(INSTANCE, "u1");

    // JSONata-extracted records — exercises the buffered path's applyTransform.
    expect(result.recordCounts.created).toBe(2);
  });
});

describe("restApiAdapter.syncInstance — pagination limits and truncation (#1164)", () => {
  let originalFetch: typeof globalThis.fetch;
  let fetchMock: jest.Mock<typeof globalThis.fetch>;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    fetchMock = jest.fn<typeof globalThis.fetch>();
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
    bulkUpdateSyncedAtMock.mockResolvedValue(0);
    softDeleteBeforeWatermarkMock.mockReset();
    softDeleteBeforeWatermarkMock.mockResolvedValue([]);
    markDeletedMock.mockClear();
    updateInstanceMock.mockReset();
    updateInstanceMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  /** A cursor upstream of `pages` pages of `size` records, cursor `p<n>`. */
  function cursorUpstream(pages: number, size: number) {
    fetchMock.mockImplementation(async (input) => {
      const cursor = new URL(String(input)).searchParams.get("after");
      const n = cursor ? Number(cursor.slice(1)) : 1;
      const items = Array.from({ length: size }, (_, i) => ({
        id: `r${(n - 1) * size + i}`,
      }));
      return new Response(
        JSON.stringify({ items, next: n < pages ? `p${n + 1}` : null }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    });
  }

  function cursorEndpoint(limits: Record<string, number>) {
    findByInstanceMock.mockResolvedValueOnce([
      {
        entity: { id: "e1", key: "items", label: "Items" },
        config: {
          path: "/items",
          method: "GET",
          recordsPath: "items",
          idField: "id",
          pagination: "cursor",
          paginationConfig: {
            cursorParam: "after",
            cursorPlacement: "query",
            cursorResponsePath: "next",
            ...limits,
          },
        },
      },
    ]);
  }

  const lastInstanceUpdate = () =>
    updateInstanceMock.mock.calls.at(-1)?.[1] as Record<string, unknown>;

  it("stops at maxPages, reaps only earlier runs' synthetic ids, and reports the truncation", async () => {
    cursorEndpoint({ maxPages: 3 });
    cursorUpstream(10, 10);

    const result = await restApiAdapter.syncInstance!(INSTANCE, "u1");

    // Three pages plus a peek at the fourth, which had records (code review).
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(recordsWritten()).toBe(30);
    // Keyed records past the limit are kept: the reap is synthetic-only.
    expect(softDeleteBeforeWatermarkMock).toHaveBeenCalledTimes(1);
    expect(softDeleteBeforeWatermarkMock.mock.calls[0]![4]).toEqual({
      sourceIdPattern: SYNTHETIC_SOURCE_ID_PATTERN,
    });
    // Nothing synthetic was reaped, so no cascade.
    expect(markDeletedMock).not.toHaveBeenCalled();
    expect(result.recordCounts.deleted).toBe(0);
    const truncated = [
      {
        connectorEntityId: "e1",
        entityLabel: "Items",
        limit: "maxPages",
        value: 3,
        pagesFetched: 3,
        recordsImported: 30,
      },
    ];
    expect(result.truncated).toEqual(truncated);
    expect(lastInstanceUpdate()).toMatchObject({
      lastSyncTruncation: truncated,
      lastErrorMessage: null,
    });
  });

  it("cuts the last page to exactly maxRecords", async () => {
    cursorEndpoint({ maxRecords: 25 });
    cursorUpstream(10, 10);

    const result = await restApiAdapter.syncInstance!(INSTANCE, "u1");

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(recordsWritten()).toBe(25);
    expect(result.truncated?.[0]).toMatchObject({
      limit: "maxRecords",
      recordsImported: 25,
    });
  });

  it("an upstream that ends at the limit reaps as before and clears the instance's truncation", async () => {
    cursorEndpoint({ maxPages: 3 });
    cursorUpstream(3, 10);

    const result = await restApiAdapter.syncInstance!(INSTANCE, "u1");

    expect(result.truncated).toBeUndefined();
    expect(softDeleteBeforeWatermarkMock).toHaveBeenCalledTimes(1);
    expect(markDeletedMock).toHaveBeenCalledTimes(1);
    expect(lastInstanceUpdate()).toMatchObject({ lastSyncTruncation: null });
  });

  it("streams no more than maxRecords on a `none` endpoint", async () => {
    findByInstanceMock.mockResolvedValueOnce([
      {
        entity: { id: "e-items", key: "items", label: "Items" },
        config: {
          path: "/items",
          method: "GET",
          recordsPath: "data.items",
          idField: "id",
          pagination: "none",
          paginationConfig: { maxRecords: 2 },
        },
      },
    ]);
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: { items: [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }] },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    );

    const result = await restApiAdapter.syncInstance!(INSTANCE, "u1");

    expect(recordsWritten()).toBe(2);
    expect(softDeleteBeforeWatermarkMock.mock.calls[0]![4]).toEqual({
      sourceIdPattern: SYNTHETIC_SOURCE_ID_PATTERN,
    });
    expect(result.truncated?.[0]).toMatchObject({
      connectorEntityId: "e-items",
      entityLabel: "Items",
      limit: "maxRecords",
      value: 2,
      recordsImported: 2,
    });
  });

  it("isn't truncated when a page/offset upstream ends exactly at the limit: the peeked page is empty (code review)", async () => {
    findByInstanceMock.mockResolvedValueOnce([
      {
        entity: { id: "e1", key: "items", label: "Items" },
        config: {
          path: "/items",
          method: "GET",
          recordsPath: "",
          idField: "id",
          pagination: "pageOffset",
          paginationConfig: {
            style: "page",
            param: "page",
            pageSize: 2,
            startPage: 1,
            stopOnShortPage: false,
            maxPages: 3,
          },
        },
      },
    ]);
    fetchMock.mockImplementation(async (input) => {
      const page = Number(new URL(String(input)).searchParams.get("page"));
      const items = page <= 3 ? [{ id: `a${page}` }, { id: `b${page}` }] : [];
      return new Response(JSON.stringify(items), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const result = await restApiAdapter.syncInstance!(INSTANCE, "u1");

    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(recordsWritten()).toBe(6);
    expect(result.truncated).toBeUndefined();
    // A full reap, not the synthetic-only one.
    expect(softDeleteBeforeWatermarkMock.mock.calls[0]![4]).toBeUndefined();
    expect(lastInstanceUpdate()).toMatchObject({ lastSyncTruncation: null });
  });

  // #1310 adversarial walk: the peek only decides whether the run was cut
  // short, so it never waits out an upstream's Retry-After.
  it("doesn't wait on a 429 when peeking past the limit; the run stays truncated (#1310)", async () => {
    findByInstanceMock.mockResolvedValueOnce([
      {
        entity: { id: "e1", key: "items", label: "Items" },
        config: {
          path: "/items",
          method: "GET",
          recordsPath: "",
          idField: "id",
          pagination: "pageOffset",
          paginationConfig: {
            style: "page",
            param: "page",
            pageSize: 2,
            startPage: 1,
            stopOnShortPage: false,
            maxPages: 1,
          },
        },
      },
    ]);
    fetchMock.mockImplementation(async (input) => {
      const page = Number(new URL(String(input)).searchParams.get("page"));
      if (page === 1) {
        return new Response(JSON.stringify([{ id: "a1" }, { id: "b1" }]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("{}", {
        status: 429,
        headers: { "content-type": "application/json", "retry-after": "5" },
      });
    });

    const started = Date.now();
    const result = await restApiAdapter.syncInstance!(INSTANCE, "u1");

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(recordsWritten()).toBe(2);
    expect(result.truncated?.[0]).toMatchObject({
      limit: "maxPages",
      value: 1,
      pagesFetched: 1,
    });
  });

  it("a keyless endpoint pages past identical pages: the repeat guard needs an id (code review)", async () => {
    findByInstanceMock.mockResolvedValueOnce([
      {
        entity: { id: "e1", key: "items", label: "Items" },
        config: {
          path: "/items",
          method: "GET",
          recordsPath: "",
          idField: null,
          pagination: "pageOffset",
          paginationConfig: {
            style: "page",
            param: "page",
            pageSize: 2,
            startPage: 1,
            stopOnShortPage: false,
          },
        },
      },
    ]);
    fetchMock.mockImplementation(async (input) => {
      const page = Number(new URL(String(input)).searchParams.get("page"));
      const items = page <= 3 ? [{ value: 0 }, { value: 0 }] : [];
      return new Response(JSON.stringify(items), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    await restApiAdapter.syncInstance!(INSTANCE, "u1");

    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(recordsWritten()).toBe(6);
  });
});

// #1308: rows whose ID repeated within the sync get their own count, and the
// result names each endpoint whose ID field repeated.
describe("restApiAdapter.syncInstance — repeated source ids (#1308)", () => {
  let originalFetch: typeof globalThis.fetch;
  let fetchMock: jest.Mock<typeof globalThis.fetch>;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    fetchMock = jest.fn<typeof globalThis.fetch>();
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch;
    bulkUpdateSyncedAtMock.mockResolvedValue(0);
    softDeleteBeforeWatermarkMock.mockReset();
    softDeleteBeforeWatermarkMock.mockResolvedValue([]);
    markDeletedMock.mockClear();
    updateInstanceMock.mockReset();
    updateInstanceMock.mockResolvedValue(undefined);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  /** One endpoint config, paged by page number; maxPages optional. */
  function endpoint(
    key: string,
    label: string,
    maxPages?: number
  ): EndpointFixture {
    return {
      entity: { id: `e-${key}`, key, label },
      config: {
        path: `/${key}`,
        method: "GET",
        recordsPath: "",
        idField: "id",
        pagination: "pageOffset",
        paginationConfig: {
          style: "page",
          param: "page",
          pageSize: 3,
          startPage: 1,
          stopOnShortPage: true,
          ...(maxPages ? { maxPages } : {}),
        },
      },
    };
  }

  /** `/<key>` answers page 1 with `rows` and page 2 empty. */
  function upstream(rowsByPath: Record<string, Array<{ id: string }>>) {
    fetchMock.mockImplementation(async (input) => {
      const url = new URL(String(input));
      const page = Number(url.searchParams.get("page"));
      const rows = page === 1 ? (rowsByPath[url.pathname] ?? []) : [];
      return new Response(JSON.stringify(rows), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
  }

  it("counts repeated ids and names the endpoint and its ID field", async () => {
    findByInstanceMock.mockResolvedValueOnce([endpoint("items", "Items")]);
    upstream({ "/items": [{ id: "a" }, { id: "b" }, { id: "a" }] });

    const result = await restApiAdapter.syncInstance!(INSTANCE, "u1");

    expect(result.recordCounts).toMatchObject({ created: 2, repeated: 1 });
    expect(result.repeatedSourceIds).toEqual([
      {
        connectorEntityId: "e-items",
        entityLabel: "Items",
        idField: "id",
        repeated: 1,
        fetched: 3,
      },
    ]);
  });

  it("reports repeated: 0 and no entries on a clean sync", async () => {
    findByInstanceMock.mockResolvedValueOnce([endpoint("items", "Items")]);
    upstream({ "/items": [{ id: "a" }, { id: "b" }] });

    const result = await restApiAdapter.syncInstance!(INSTANCE, "u1");

    expect(result.recordCounts.repeated).toBe(0);
    expect(result.repeatedSourceIds).toBeUndefined();
  });

  it("lists only the endpoints that repeated", async () => {
    findByInstanceMock.mockResolvedValueOnce([
      endpoint("items", "Items"),
      endpoint("other", "Other"),
    ]);
    upstream({
      "/items": [{ id: "a" }, { id: "b" }],
      "/other": [{ id: "x" }, { id: "x" }, { id: "x" }],
    });

    const result = await restApiAdapter.syncInstance!(INSTANCE, "u1");

    expect(result.recordCounts).toMatchObject({ created: 3, repeated: 2 });
    expect(result.repeatedSourceIds).toEqual([
      expect.objectContaining({
        connectorEntityId: "e-other",
        repeated: 2,
        fetched: 3,
      }),
    ]);
  });

  it("reports repeats on a sync that also stopped at a limit", async () => {
    findByInstanceMock.mockResolvedValueOnce([endpoint("items", "Items", 1)]);
    fetchMock.mockImplementation(
      async () =>
        new Response(JSON.stringify([{ id: "a" }, { id: "a" }, { id: "b" }]), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
    );

    const result = await restApiAdapter.syncInstance!(INSTANCE, "u1");

    expect(result.truncated?.[0]).toMatchObject({ limit: "maxPages" });
    expect(result.repeatedSourceIds?.[0]).toMatchObject({
      repeated: 1,
      fetched: 3,
    });
  });
});
