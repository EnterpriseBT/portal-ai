import { jest, describe, it, expect, beforeEach } from "@jest/globals";

const mockRedisSet = jest.fn<() => Promise<unknown>>().mockResolvedValue("OK");
const mockRedisGet = jest
  .fn<(key: string) => Promise<string | null>>()
  .mockResolvedValue(null);
const mockRedisPublish = jest.fn<() => Promise<number>>().mockResolvedValue(1);

// #1305: a parent's view mapping (a hash and a list), as an in-memory fake.
const viewHashes = new Map<string, Map<string, string>>();
const viewLists = new Map<string, string[]>();
const mockPexpire = jest.fn<() => Promise<number>>().mockResolvedValue(1);
const viewRedis = {
  hget: async (key: string, field: string) =>
    viewHashes.get(key)?.get(field) ?? null,
  hset: async (key: string, field: string, value: string) => {
    const h = viewHashes.get(key) ?? new Map<string, string>();
    h.set(field, value);
    viewHashes.set(key, h);
    return 1;
  },
  hdel: async (key: string, ...fields: string[]) => {
    fields.forEach((f) => viewHashes.get(key)?.delete(f));
    return fields.length;
  },
  lrem: async (key: string, _count: number, value: string) => {
    viewLists.set(
      key,
      (viewLists.get(key) ?? []).filter((v) => v !== value)
    );
    return 1;
  },
  lpush: async (key: string, value: string) => {
    viewLists.set(key, [value, ...(viewLists.get(key) ?? [])]);
    return 1;
  },
  lrange: async (key: string, start: number, stop: number) => {
    const list = viewLists.get(key) ?? [];
    return list.slice(start, stop === -1 ? undefined : stop + 1);
  },
  ltrim: async (key: string, start: number, stop: number) => {
    viewLists.set(key, (viewLists.get(key) ?? []).slice(start, stop + 1));
    return "OK";
  },
  pttl: async () => 3_600_000,
  pexpire: mockPexpire,
};

jest.unstable_mockModule("../../utils/redis.util.js", () => ({
  getRedisClient: () => ({
    set: mockRedisSet,
    get: mockRedisGet,
    publish: mockRedisPublish,
    ...viewRedis,
  }),
}));

const mockRunSqlQuery = jest
  .fn<() => Promise<unknown>>()
  .mockResolvedValue({ rows: [] });

jest.unstable_mockModule("../../services/portal-sql.service.js", () => ({
  stationScope: (stationId: string) => ({ kind: "station", stationId }),
  SOURCE_VIEW_KEY: "source",
  userPrincipal: (userId: string) => ({ type: "user", userId }),
  sessionExecutionKey: (p: {
    type: string;
    userId?: string;
    groupId?: string;
  }) => `${p.type}:${p.userId ?? p.groupId}`,
  PortalSqlService: {
    runSqlQuery: mockRunSqlQuery,
  },
}));

const { PortalSqlHandleService } =
  await import("../../services/portal-sql-handle.service.js");
const { ApiCode } = await import("../../constants/api-codes.constants.js");
const { validatePortalSql } =
  await import("../../services/portal-sql-validation.util.js");

beforeEach(() => {
  jest.clearAllMocks();
  mockRedisSet.mockResolvedValue("OK");
  mockRedisGet.mockResolvedValue(null);
  mockRedisPublish.mockResolvedValue(1);
});

describe("PortalSqlHandleService.produce", () => {
  it("returns an envelope with rowCount, schema, samplePeek", async () => {
    const rows = Array.from({ length: 50 }, (_, i) => ({
      // First-row value drives detection; use a non-integer so the
      // first sample registers as numeric.
      acreage: 0.5 + i * 1.5,
      assessed_value: 10000 + i,
    }));
    mockRunSqlQuery.mockResolvedValueOnce({ rows });

    const { envelope } = await PortalSqlHandleService.produce({
      stationId: "station-1",
      organizationId: "org-1",
      userId: "user-1",
      sql: "SELECT acreage, assessed_value FROM parcels",
    });

    expect(envelope.queryHandle).toMatch(/^qh-/);
    expect(envelope.rowCount).toBe(50);
    expect(envelope.schema).toEqual([
      { name: "acreage", type: "numeric" },
      { name: "assessed_value", type: "integer" },
    ]);
    expect(envelope).not.toHaveProperty("sampled");
    expect(envelope.samplePeek).toHaveLength(10);
    expect(envelope.samplePeek[0]).toEqual({
      acreage: 0.5,
      assessed_value: 10000,
    });
  });

  // #129: the envelope retains the query so the cursor tier can re-execute it.
  // Streamability is decided at read time (streamHandle branches on rowCount;
  // the tool declares its order — decision B), so the envelope carries no
  // precomputed sort key / cursor flag.
  it("retains sql for cursor-tier re-execution", async () => {
    mockRunSqlQuery.mockResolvedValueOnce({ rows: [{ x: 1 }] });
    const { envelope } = await PortalSqlHandleService.produce({
      stationId: "station-1",
      organizationId: "org-1",
      userId: "user-1",
      sql: "SELECT x FROM t",
    });
    expect(envelope.sql).toBe("SELECT x FROM t");
    expect(envelope).not.toHaveProperty("sortKey");
    expect(envelope).not.toHaveProperty("cursor");
  });

  // #130 E1a: the job tier passes an elevated statement_timeout through to
  // runSqlQuery so a long scan runs off-thread; the synchronous path omits it.
  it("threads statementTimeoutMs through to runSqlQuery when supplied", async () => {
    mockRunSqlQuery.mockResolvedValueOnce({ rows: [{ x: 1 }] });
    await PortalSqlHandleService.produce({
      stationId: "station-1",
      organizationId: "org-1",
      userId: "user-1",
      sql: "SELECT x FROM t",
      statementTimeoutMs: 120_000,
    });
    const call = (
      mockRunSqlQuery.mock.calls[0] as unknown as [
        { statementTimeoutMs?: number },
      ]
    )[0];
    expect(call.statementTimeoutMs).toBe(120_000);
  });

  it("omits statementTimeoutMs on the synchronous path (runSqlQuery defaults it)", async () => {
    mockRunSqlQuery.mockResolvedValueOnce({ rows: [{ x: 1 }] });
    await PortalSqlHandleService.produce({
      stationId: "station-1",
      organizationId: "org-1",
      userId: "user-1",
      sql: "SELECT x FROM t",
    });
    const call = (
      mockRunSqlQuery.mock.calls[0] as unknown as [
        { statementTimeoutMs?: number },
      ]
    )[0];
    expect(call.statementTimeoutMs).toBeUndefined();
  });

  // #1267: produce stages in a total order and records it on the meta, so a
  // later page can continue past the saved copy. Never on the envelope.
  describe("stable order (#1267)", () => {
    function storedMeta(): Record<string, unknown> {
      const calls = mockRedisSet.mock.calls as unknown as Array<
        [string, string]
      >;
      const metaCall = calls.find(
        (c) => typeof c[0] === "string" && c[0].endsWith(":meta")
      );
      return JSON.parse(metaCall![1]) as Record<string, unknown>;
    }

    it("asks for a stable order and records the order applied", async () => {
      const order = {
        keys: [{ column: "x", direction: "asc", nulls: "last" }],
        tiebreaker: "_record_id",
      };
      mockRunSqlQuery.mockResolvedValueOnce({
        rows: [{ _record_id: "r1", x: 1 }],
        appliedOrder: order,
      });
      const { envelope } = await PortalSqlHandleService.produce({
        stationId: "station-1",
        organizationId: "org-1",
        userId: "user-1",
        sql: "SELECT _record_id, x FROM t ORDER BY x",
      });
      const call = (
        mockRunSqlQuery.mock.calls as unknown as Array<
          [{ stableOrder?: boolean }]
        >
      )[0]![0];
      expect(call.stableOrder).toBe(true);
      expect(storedMeta()._order).toEqual(order);
      expect(envelope).not.toHaveProperty("_order");
    });

    it("records a null order when the query's order can't be continued", async () => {
      mockRunSqlQuery.mockResolvedValueOnce({
        rows: [{ x: 1 }],
        appliedOrder: null,
      });
      await PortalSqlHandleService.produce({
        stationId: "station-1",
        organizationId: "org-1",
        userId: "user-1",
        sql: "SELECT x FROM t ORDER BY x * 2",
      });
      expect(storedMeta()._order).toBeNull();
    });
  });

  // #129 slice 2: the stored meta carries station/org (internal) so the
  // cursor tier can re-execute `sql` via PortalSqlService. They are NOT on
  // the agent-facing envelope.
  it("stores stationId/organizationId on the meta but not the envelope", async () => {
    mockRunSqlQuery.mockResolvedValueOnce({ rows: [{ x: 1 }] });
    const { envelope } = await PortalSqlHandleService.produce({
      stationId: "station-9",
      organizationId: "org-9",
      userId: "user-1",
      sql: "SELECT x FROM t",
    });
    // not on the public envelope
    expect(
      (envelope as unknown as Record<string, unknown>)._stationId
    ).toBeUndefined();
    // present on the stored meta JSON
    const calls = mockRedisSet.mock.calls as unknown as Array<[string, string]>;
    const metaCall = calls.find(
      (c) => typeof c[0] === "string" && c[0].endsWith(":meta")
    );
    expect(metaCall).toBeDefined();
    const stored = JSON.parse(metaCall![1]) as Record<string, unknown>;
    expect(stored._stationId).toBe("station-9");
    expect(stored._organizationId).toBe("org-9");
  });

  // #1267: a result is never sampled; under the cap every row is staged.
  it("stages every row of a 60,000-row result, unsampled and untruncated", async () => {
    const rows = Array.from({ length: 60_000 }, (_, i) => ({ x: i }));
    mockRunSqlQuery.mockResolvedValueOnce({ rows });

    const { envelope } = await PortalSqlHandleService.produce({
      stationId: "station-1",
      organizationId: "org-1",
      userId: "user-1",
      sql: "SELECT x FROM huge",
    });

    expect(envelope).not.toHaveProperty("sampled");
    expect(envelope).not.toHaveProperty("sampleSize");
    expect(envelope.rowCount).toBe(60_000);
    expect(envelope.truncated).toBe(false);
  });

  it("writes meta + batches to Redis and publishes data + complete events", async () => {
    const rows = Array.from({ length: 2_500 }, (_, i) => ({ x: i }));
    mockRunSqlQuery.mockResolvedValueOnce({ rows });

    const { envelope } = await PortalSqlHandleService.produce({
      stationId: "station-1",
      organizationId: "org-1",
      userId: "user-1",
      sql: "SELECT x FROM mid",
    });

    // 1 meta + 3 batches (2500 / 1000 → ceil(2.5) = 3)
    expect(mockRedisSet).toHaveBeenCalledTimes(4);
    // #685: nothing is published. The SSE stream that subscribed was removed
    // (no caller, and it could never receive batches published before the UI
    // knew the handle id); the snapshot endpoint reads the staged batches.
    expect(mockRedisPublish).not.toHaveBeenCalled();
    expect(envelope.queryHandle).toMatch(/^qh-/);
  });

  it("derives schema entries with detected types", async () => {
    mockRunSqlQuery.mockResolvedValueOnce({
      rows: [
        {
          name: "Alice",
          age: 33,
          balance: 99.5,
          active: true,
          created: new Date(),
          tags: { count: 2 },
        },
      ],
    });

    const { envelope } = await PortalSqlHandleService.produce({
      stationId: "station-1",
      organizationId: "org-1",
      userId: "user-1",
      sql: "SELECT * FROM users LIMIT 1",
    });

    const map = new Map(envelope.schema.map((s) => [s.name, s.type]));
    expect(map.get("name")).toBe("text");
    expect(map.get("age")).toBe("integer");
    expect(map.get("balance")).toBe("numeric");
    expect(map.get("active")).toBe("boolean");
    expect(map.get("created")).toBe("timestamptz");
    expect(map.get("tags")).toBe("jsonb");
  });

  it("throws REQUEST_PAYLOAD_TOO_LARGE when upstream collapsed to a sample shape", async () => {
    mockRunSqlQuery.mockResolvedValueOnce({
      truncated: true,
      sample: [{ x: 1 }],
      totalCount: 10_000_000,
      columnSizes: { x: 4 },
      hint: "too big",
    });

    await expect(
      PortalSqlHandleService.produce({
        stationId: "station-1",
        organizationId: "org-1",
        userId: "user-1",
        sql: "SELECT * FROM gigantic",
      })
    ).rejects.toMatchObject({ code: ApiCode.REQUEST_PAYLOAD_TOO_LARGE });
  });
});

describe("PortalSqlHandleService.getSnapshot", () => {
  it("throws READ_HANDLE_EXPIRED when the handle's meta key is missing", async () => {
    mockRedisGet.mockResolvedValueOnce(null);

    await expect(
      PortalSqlHandleService.getSnapshot("qh-missing", {
        offset: 0,
        limit: 100,
      })
    ).rejects.toMatchObject({ code: ApiCode.READ_HANDLE_EXPIRED });
  });

  it("throws READ_HANDLE_EXPIRED for a transform handle staged before #1370", async () => {
    mockRedisGet.mockResolvedValueOnce(
      JSON.stringify({
        queryHandle: "qh-legacy",
        sql: null,
        organizationId: "org-1",
        userId: "user-1",
        _transform: { sourceHandle: "qh-root", kind: "technical_indicator" },
      })
    );

    await expect(
      PortalSqlHandleService.getMeta("qh-legacy")
    ).rejects.toMatchObject({ code: ApiCode.READ_HANDLE_EXPIRED });
  });

  it("returns a paged window from cached batches", async () => {
    const meta = JSON.stringify({
      queryHandle: "qh-x",
      rowCount: 1_500,
      schema: [],
      truncated: false,
      samplePeek: [],
    });
    const batch0 = JSON.stringify(
      Array.from({ length: 1_000 }, (_, i) => ({ x: i }))
    );
    const batch1 = JSON.stringify(
      Array.from({ length: 500 }, (_, i) => ({ x: 1_000 + i }))
    );

    mockRedisGet.mockImplementation(async (key) => {
      if (key.endsWith(":meta")) return meta;
      if (key.endsWith(":batches:0")) return batch0;
      if (key.endsWith(":batches:1")) return batch1;
      return null;
    });

    const result = await PortalSqlHandleService.getSnapshot("qh-x", {
      offset: 950,
      limit: 100,
    });

    expect(result.total).toBe(1_500);
    expect(result.offset).toBe(950);
    expect(result.rows).toHaveLength(100);
    expect(result.rows[0]).toEqual({ x: 950 });
    expect(result.rows[99]).toEqual({ x: 1_049 });
  });

  it("caps limit at 5_000", async () => {
    mockRedisGet.mockImplementationOnce(async () =>
      JSON.stringify({
        queryHandle: "qh-x",
        rowCount: 10_000,
        schema: [],
        truncated: false,
        samplePeek: [],
      })
    );
    mockRedisGet.mockImplementation(async () => null);

    const result = await PortalSqlHandleService.getSnapshot("qh-x", {
      offset: 0,
      limit: 50_000,
    });

    expect(result.limit).toBe(5_000);
  });
});

// #129 slice 2: the cursor stream (streamHandle).
describe("PortalSqlHandleService.streamHandle", () => {
  async function collect<T>(gen: AsyncGenerator<T>): Promise<T[]> {
    const out: T[] = [];
    for await (const x of gen) out.push(x);
    return out;
  }

  const baseMeta = {
    queryHandle: "qh-s",
    schema: [
      { name: "id", type: "integer" },
      { name: "ts", type: "integer" },
    ],
    truncated: false,
    samplePeek: [],
    sql: "SELECT id, ts FROM t",
    _stationId: "st",
    _organizationId: "org",
    _userId: "user-1",
  };

  it("≤cap: yields the snapshot sorted by (orderBy, id), no re-execution", async () => {
    const meta = { ...baseMeta, rowCount: 4 };
    const batch = [
      { id: 3, ts: 2 },
      { id: 1, ts: 1 },
      { id: 2, ts: 2 },
      { id: 0, ts: 0 },
    ];
    mockRedisGet.mockImplementation(async (key: string) => {
      if (key.endsWith(":meta")) return JSON.stringify(meta);
      if (key.endsWith(":batches:0")) return JSON.stringify(batch);
      return null;
    });

    const flat = (
      await collect(PortalSqlHandleService.streamHandle("qh-s", "ts"))
    ).flat();
    expect(flat.map((r) => r.id)).toEqual([0, 1, 2, 3]); // (ts,id) order
    expect(mockRunSqlQuery).not.toHaveBeenCalled();
  });

  it(">cap: keyset re-executes, advancing the cursor, terminating on a short page", async () => {
    const meta = { ...baseMeta, rowCount: 100_001, truncated: true };
    mockRedisGet.mockImplementation(async (key: string) =>
      key.endsWith(":meta") ? JSON.stringify(meta) : null
    );
    const fullPage = Array.from({ length: 1000 }, (_, i) => ({ id: i, ts: i }));
    const shortPage = [{ id: 1000, ts: 1000 }];
    mockRunSqlQuery
      .mockResolvedValueOnce({ rows: fullPage })
      .mockResolvedValueOnce({ rows: shortPage });

    const out = await collect(
      PortalSqlHandleService.streamHandle("qh-s", "ts")
    );
    expect(out).toHaveLength(2);
    expect(out[0]).toHaveLength(1000);
    expect(out[1]).toHaveLength(1);
    expect(mockRunSqlQuery).toHaveBeenCalledTimes(2);

    const calls = mockRunSqlQuery.mock.calls as unknown as Array<
      [{ sql: string }]
    >;
    const firstSql = calls[0][0].sql;
    // #667: the handle query sits on its own lines inside the wrapper.
    expect(firstSql).toContain(
      `SELECT * FROM (\nSELECT id, ts FROM t\n) "_cur"`
    );
    expect(firstSql).toContain(`ORDER BY "ts" ASC, "id" ASC`);
    expect(firstSql).toContain("LIMIT 1000");
    expect(firstSql).not.toContain("WHERE");

    const secondSql = calls[1][0].sql;
    expect(secondSql).toContain(`WHERE ("ts", "id") > (999, 999)`);
  });

  it("throws when the result lacks a unique id tiebreaker", async () => {
    const meta = {
      ...baseMeta,
      rowCount: 5,
      schema: [{ name: "ts", type: "integer" }],
    };
    mockRedisGet.mockImplementation(async (key: string) =>
      key.endsWith(":meta") ? JSON.stringify(meta) : null
    );
    await expect(
      collect(PortalSqlHandleService.streamHandle("qh-s", "ts"))
    ).rejects.toMatchObject({ code: ApiCode.COMPUTE_INPUT_TOO_LARGE });
  });
});

describe("PortalSqlHandleService.produce — matchedCount (#340)", () => {
  it("requests the exact total and reports it when present", async () => {
    // Mock the probe as capped (totalCount 100_001) but the exact count as
    // the true total — rowCount stays the probe, matchedCount is the truth.
    mockRunSqlQuery.mockResolvedValueOnce({
      rows: [{ x: 1 }],
      totalCount: 100_001,
      exactTotal: 413_311,
    });
    const { envelope } = await PortalSqlHandleService.produce({
      stationId: "s",
      organizationId: "o",
      userId: "user-1",
      sql: "SELECT x FROM big",
    });
    expect(envelope.rowCount).toBe(100_001);
    expect(envelope.truncated).toBe(true);
    expect(envelope.matchedCount).toBe(413_311);
    expect(envelope.matchedCountExact).toBe(true);
    // It asked runSqlQuery for the exact count (sql is non-null).
    expect(mockRunSqlQuery).toHaveBeenCalledWith(
      expect.objectContaining({ computeExactTotal: true })
    );
  });

  it("falls back to the rowCount lower bound when the exact count is null", async () => {
    mockRunSqlQuery.mockResolvedValueOnce({
      rows: [{ x: 1 }],
      totalCount: 100_001,
      exactTotal: null,
    });
    const { envelope } = await PortalSqlHandleService.produce({
      stationId: "s",
      organizationId: "o",
      userId: "user-1",
      sql: "SELECT x FROM big",
    });
    expect(envelope.rowCount).toBe(100_001);
    expect(envelope.matchedCount).toBe(100_001);
    expect(envelope.matchedCountExact).toBe(false);
  });

  it("produceFromRows reports the handed count as the exact matched total", async () => {
    const rows = Array.from({ length: 7 }, (_, i) => ({ x: i }));
    const { envelope } = await PortalSqlHandleService.produceFromRows({
      rows,
      stationId: "s",
      organizationId: "o",
    });
    expect(envelope.matchedCount).toBe(7);
    expect(envelope.matchedCountExact).toBe(true);
  });
});

describe("handle re-execution (#667 — a commented handle query in every wrapper)", () => {
  const meta = (rowCount: number) =>
    JSON.stringify({
      queryHandle: "qh-667",
      rowCount,
      schema: [
        { name: "_record_id", type: "string" },
        { name: "d", type: "date" },
        { name: "r", type: "numeric" },
      ],
      truncated: false,
      samplePeek: [],
      sql: "SELECT _record_id, d, r FROM parcels -- note",
      _stationId: "s1",
      _organizationId: "o1",
      _userId: "u1",
    });
  const sentSql = () =>
    (mockRunSqlQuery.mock.calls as unknown as Array<[{ sql: string }]>).map(
      (c) => c[0].sql
    );

  it("aggregateOverHandle's wrapper validates", async () => {
    mockRedisGet.mockResolvedValue(meta(10));
    mockRunSqlQuery.mockResolvedValueOnce({ rows: [{ n: 1 }] });
    await PortalSqlHandleService.aggregateOverHandle("qh-667", "count(*) AS n");
    expect(sentSql()).toHaveLength(1);
    expect(() => validatePortalSql(sentSql()[0])).not.toThrow();
  });

  it("streamHandle's keyset wrapper validates", async () => {
    mockRedisGet.mockResolvedValue(meta(1_000_000));
    mockRunSqlQuery.mockResolvedValueOnce({ rows: [] });
    const batches = [];
    for await (const b of PortalSqlHandleService.streamHandle("qh-667", "d"))
      batches.push(b);
    expect(sentSql().length).toBeGreaterThan(0);
    for (const q of sentSql()) expect(() => validatePortalSql(q)).not.toThrow();
  });
});

// #704: a large geometry in the first rows must not reach the model through
// samplePeek — the staged rows (UI-only) keep the full value.
describe("samplePeek is capped for the model (#704)", () => {
  const bigGeom = "0102000020E6100000".padEnd(200_000, "A");
  const rows = () =>
    Array.from({ length: 150 }, (_, i) => ({
      id: i,
      geom: i < 5 ? bigGeom : "0101000020E6100000",
    }));

  const stagedRows = () =>
    mockRedisSet.mock.calls
      .map((c) => (c as unknown as [string, string])[1])
      .map((v) => JSON.parse(v) as unknown)
      .filter((v): v is Array<Record<string, unknown>> => Array.isArray(v))
      .flat();

  it("produce truncates big cells in the peek but stages them whole", async () => {
    mockRunSqlQuery.mockResolvedValueOnce({ rows: rows() });
    const { envelope } = await PortalSqlHandleService.produce({
      stationId: "s",
      organizationId: "o",
      userId: "user-1",
      sql: "SELECT id, geom FROM contours",
    });
    expect(envelope.samplePeek[0].geom).toBe(
      `…<truncated, original ${bigGeom.length}b>`
    );
    expect(envelope.samplePeek[0].id).toBe(0);
    expect(
      Buffer.byteLength(JSON.stringify(envelope.samplePeek), "utf8")
    ).toBeLessThanOrEqual(100_000);
    expect(stagedRows()[0].geom).toBe(bigGeom);
  });

  it("produceFromRows truncates big cells in the peek but stages them whole", async () => {
    const { envelope } = await PortalSqlHandleService.produceFromRows({
      rows: rows(),
      stationId: "s",
      organizationId: "o",
    });
    expect(envelope.samplePeek[0].geom).toBe(
      `…<truncated, original ${bigGeom.length}b>`
    );
    expect(stagedRows()[0].geom).toBe(bigGeom);
  });
});

// #640: a pin's handle carries the pin, so the snapshot route authorizes its
// readers by the pin; the definer stays `_userId` for cursor re-execution.
describe("produce for a pin (#640)", () => {
  const storedMeta = () =>
    mockRedisSet.mock.calls
      .map((c) => (c as unknown as [string, string])[1])
      .map((v) => JSON.parse(v) as unknown)
      .find(
        (v): v is Record<string, unknown> =>
          !!v && !Array.isArray(v) && "_organizationId" in (v as object)
      );

  it("records the pin beside the definer", async () => {
    mockRunSqlQuery.mockResolvedValueOnce({ rows: [{ id: 1 }] });
    await PortalSqlHandleService.produce({
      stationId: "s",
      organizationId: "o",
      userId: "definer-1",
      sql: "SELECT id FROM parcels",
      portalResultId: "pin-1",
    });
    expect(storedMeta()).toMatchObject({
      _userId: "definer-1",
      _portalResultId: "pin-1",
    });
  });

  it("records no pin for an ordinary handle", async () => {
    mockRunSqlQuery.mockResolvedValueOnce({ rows: [{ id: 1 }] });
    await PortalSqlHandleService.produce({
      stationId: "s",
      organizationId: "o",
      userId: "user-1",
      sql: "SELECT id FROM parcels",
    });
    expect(storedMeta()).not.toHaveProperty("_portalResultId");
  });
});

// #1248: a handle remembers whose access produced it, and re-runs with it.
describe("a handle's execution (#1248)", () => {
  const storedMeta = () =>
    mockRedisSet.mock.calls
      .map((c) => (c as unknown as [string, string])[1])
      .map((v) => JSON.parse(v) as unknown)
      .find(
        (v): v is Record<string, unknown> =>
          !!v && !Array.isArray(v) && "_organizationId" in (v as object)
      );
  const group = { type: "group" as const, groupId: "g-1" };
  const aliases = [{ key: "deals", curatedViewId: "v-9" }];

  it("records the caller's execution key for an ordinary handle", async () => {
    mockRunSqlQuery.mockResolvedValueOnce({ rows: [{ id: 1 }] });
    await PortalSqlHandleService.produce({
      stationId: "s",
      organizationId: "o",
      userId: "user-1",
      sql: "SELECT id FROM t",
    });
    expect(storedMeta()).toMatchObject({ _executionKey: "user:user-1" });
    expect(storedMeta()).not.toHaveProperty("_principal");
    expect(storedMeta()).not.toHaveProperty("_aliases");
  });

  it("runs as, and records, a group principal and its aliases", async () => {
    mockRunSqlQuery.mockResolvedValueOnce({ rows: [{ id: 1 }] });
    await PortalSqlHandleService.produce({
      stationId: "s",
      organizationId: "o",
      userId: "reader-1",
      sql: "SELECT id FROM deals",
      principal: group,
      session: { aliases },
    });
    expect(mockRunSqlQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "reader-1",
        principal: group,
        session: { aliases },
      })
    );
    expect(storedMeta()).toMatchObject({
      _userId: "reader-1",
      _principal: group,
      _aliases: aliases,
      _executionKey: "group:g-1",
    });
  });

  it("re-executes past the saved copy with the stored principal and aliases", async () => {
    const meta = {
      queryHandle: "qh-x",
      rowCount: 100_001,
      truncated: true,
      schema: [
        { name: "id", type: "integer" },
        { name: "ts", type: "integer" },
      ],
      samplePeek: [],
      sql: "SELECT id, ts FROM deals",
      _stationId: "s",
      _organizationId: "o",
      _userId: "reader-1",
      _principal: group,
      _aliases: aliases,
      _executionKey: "group:g-1",
    };
    mockRedisGet.mockImplementation(async (key: string) =>
      key.endsWith(":meta") ? JSON.stringify(meta) : null
    );
    mockRunSqlQuery.mockResolvedValueOnce({ rows: [{ id: 1, ts: 1 }] });
    const it = PortalSqlHandleService.streamHandle("qh-x", "ts");
    for await (const _ of it) void _;
    expect(mockRunSqlQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "reader-1",
        principal: group,
        session: { aliases },
      })
    );
  });
});

// #1038 review: a handle's pages re-check the reader's access, but one check
// covers a short window, so a chart paging a large handle doesn't run an
// EXPLAIN per page on the shared pool.
describe("PortalSqlHandleService.authorizeCallerRead — decision window (#1038)", () => {
  const caller = { organizationId: "org-1", userId: "user-1" };
  let seq = 0;
  const meta = () =>
    ({
      queryHandle: `qh-window-${++seq}`,
      sql: "SELECT id FROM parcels",
      _stationId: "st-1",
      _organizationId: "org-1",
      _userId: "user-1",
    }) as never;

  it("checks once within the window, then again after it", async () => {
    const explainSqlQuery = jest.fn(async () => ({
      totalCost: 1,
      estimatedRows: 1,
    }));
    let now = 1_000_000;
    const deps = { explainSqlQuery: explainSqlQuery as never, now: () => now };
    const m = meta();

    await PortalSqlHandleService.authorizeCallerRead(m, caller, deps);
    await PortalSqlHandleService.authorizeCallerRead(m, caller, deps);
    expect(explainSqlQuery).toHaveBeenCalledTimes(1);

    now += 31_000;
    await PortalSqlHandleService.authorizeCallerRead(m, caller, deps);
    expect(explainSqlQuery).toHaveBeenCalledTimes(2);
  });

  it("never remembers a refusal", async () => {
    const { ApiError } = await import("../../services/http.service.js");
    const { STALE_REFERENCE } =
      await import("../../services/portal-sql-validation.util.js");
    const explainSqlQuery = jest.fn(async () => {
      throw new ApiError(400, ApiCode.PORTAL_SQL_FORBIDDEN, "unknown entity", {
        reason: STALE_REFERENCE,
      });
    });
    const deps = { explainSqlQuery: explainSqlQuery as never, now: () => 5 };
    const m = meta();

    await expect(
      PortalSqlHandleService.authorizeCallerRead(m, caller, deps)
    ).rejects.toMatchObject({ code: ApiCode.READ_HANDLE_EXPIRED });
    await expect(
      PortalSqlHandleService.authorizeCallerRead(m, caller, deps)
    ).rejects.toMatchObject({ code: ApiCode.READ_HANDLE_EXPIRED });
    expect(explainSqlQuery).toHaveBeenCalledTimes(2);
  });

  it("keys the window by reader: another user is checked on their own", async () => {
    const explainSqlQuery = jest.fn(async () => ({
      totalCost: 1,
      estimatedRows: 1,
    }));
    const deps = { explainSqlQuery: explainSqlQuery as never, now: () => 7 };
    const m = meta();

    await PortalSqlHandleService.authorizeCallerRead(m, caller, deps);
    await PortalSqlHandleService.authorizeCallerRead(
      m,
      { organizationId: "org-1", userId: "user-2" },
      deps
    );
    expect(explainSqlQuery).toHaveBeenCalledTimes(2);
  });
});

// #1038 (adversarial A): what a tool may read of a handle it's handed by id:
// the caller's own handle in their org, while they can still read its query.
describe("PortalSqlHandleService.authorizeToolRead (#1038)", () => {
  const caller = { organizationId: "org-1", userId: "user-1" };
  let seq = 0;
  const stage = (meta: Record<string, unknown>) => {
    const id = `qh-tool-${++seq}`;
    mockRedisGet.mockImplementation(async (key: string) =>
      key.includes(id)
        ? JSON.stringify({
            queryHandle: id,
            sql: "SELECT id FROM parcels",
            _stationId: "st-1",
            _organizationId: "org-1",
            _userId: "user-1",
            ...meta,
          })
        : null
    );
    return id;
  };
  const explainOk = () =>
    jest.fn(async () => ({ totalCost: 1, estimatedRows: 1 }));

  it("allows the caller's own handle, after the access re-check", async () => {
    const id = stage({});
    const explainSqlQuery = explainOk();
    await PortalSqlHandleService.authorizeToolRead(id, caller, {
      explainSqlQuery: explainSqlQuery as never,
    });
    expect(explainSqlQuery).toHaveBeenCalled();
  });

  it.each([
    ["another org's", { _organizationId: "org-2" }],
    ["another user's", { _userId: "user-2" }],
    ["a pin's", { _portalResultId: "pin-1" }],
  ])("refuses %s handle as expired", async (_label, meta) => {
    const id = stage(meta);
    await expect(
      PortalSqlHandleService.authorizeToolRead(id, caller, {
        explainSqlQuery: explainOk() as never,
      })
    ).rejects.toMatchObject({ code: ApiCode.READ_HANDLE_EXPIRED });
  });

  it("refuses an unknown handle as expired", async () => {
    await expect(
      PortalSqlHandleService.authorizeToolRead("qh-missing", caller, {
        explainSqlQuery: explainOk() as never,
      })
    ).rejects.toMatchObject({ code: ApiCode.READ_HANDLE_EXPIRED });
  });
});

// ── getPage (#1267) ─────────────────────────────────────────────────

describe("PortalSqlHandleService.getPage (#1267)", () => {
  type Row = { _record_id: string; n: number };
  const ORDER = {
    keys: [{ column: "n", direction: "asc" as const, nulls: "last" as const }],
    tiebreaker: "_record_id" as const,
  };
  // A saved copy of 5 rows (n = 0..4) of a 12-row result.
  const SAVED: Row[] = Array.from({ length: 5 }, (_, i) => ({
    _record_id: `r${i}`,
    n: i,
  }));
  const META = {
    queryHandle: "qh-p",
    rowCount: 6,
    matchedCount: 12,
    matchedCountExact: true,
    schema: [],
    truncated: true,
    samplePeek: [],
    sql: "SELECT _record_id, n FROM t ORDER BY n",
    _stationId: "st-1",
    _organizationId: "org-1",
    _userId: "user-1",
    _order: ORDER,
    _savedCount: 5,
  };

  function stageInRedis(meta: Record<string, unknown> = META): void {
    mockRedisGet.mockImplementation(async (key: string) => {
      if (key.endsWith(":meta")) return JSON.stringify(meta);
      if (key.endsWith(":batches:0")) return JSON.stringify(SAVED);
      return null;
    });
  }

  /** The query re-run: rows n = 5..11, as Postgres would return after
   *  the cursor, honouring the LIMIT. */
  function continuation(): void {
    mockRunSqlQuery.mockImplementation(async (...args: unknown[]) => {
      const { sql } = args[0] as { sql: string };
      const after = Number(/"n" > '(\d+)'/.exec(sql)?.[1]);
      const limit = Number(/LIMIT (\d+)$/.exec(sql)?.[1]);
      const rows: Row[] = [];
      for (let n = after + 1; n < 12 && rows.length < limit; n++) {
        rows.push({ _record_id: `r${n}`, n });
      }
      return { rows };
    });
  }

  async function page(req: {
    offset?: number;
    cursor?: string;
    limit: number;
  }) {
    const meta = await PortalSqlHandleService.getMeta("qh-p");
    return PortalSqlHandleService.getPage("qh-p", meta, req);
  }

  it("serves a page within the saved copy without re-running the query", async () => {
    stageInRedis();
    const res = await page({ offset: 0, limit: 3 });
    expect(res.rows.map((r) => r.n)).toEqual([0, 1, 2]);
    expect(res).toMatchObject({
      total: 5,
      offset: 0,
      range: { from: 1, to: 3 },
      truncated: true,
      matchedCount: 12,
      matchedCountExact: true,
      continuable: true,
      nextCursor: null,
    });
    expect(mockRunSqlQuery).not.toHaveBeenCalled();
  });

  it("fills a page that crosses the saved copy's end from the query, as the handle's user", async () => {
    stageInRedis();
    continuation();
    const res = await page({ offset: 3, limit: 4 });
    expect(res.rows.map((r) => r.n)).toEqual([3, 4, 5, 6]);
    expect(res.range).toEqual({ from: 4, to: 7 });
    expect(res.nextCursor).toEqual(expect.any(String));
    const call = (
      mockRunSqlQuery.mock.calls as unknown as Array<
        [{ sql: string; userId: string; stationId: string }]
      >
    )[0]![0];
    expect(call.userId).toBe("user-1");
    expect(call.stationId).toBe("st-1");
    expect(call.sql).toContain(`ORDER BY "n" ASC NULLS LAST, "_record_id" ASC`);
  });

  it("pages on by cursor to the last row, each row once", async () => {
    stageInRedis();
    continuation();
    const seen: number[] = [];
    let res = await page({ offset: 0, limit: 5 });
    seen.push(...res.rows.map((r) => Number(r.n)));
    expect(res.nextCursor).toEqual(expect.any(String));
    while (res.nextCursor) {
      res = await page({ cursor: res.nextCursor, limit: 5 });
      seen.push(...res.rows.map((r) => Number(r.n)));
    }
    expect(seen).toEqual(Array.from({ length: 12 }, (_, i) => i));
    expect(res.range).toEqual({ from: 11, to: 12 });
  });

  it("has no next page within the saved copy of an untruncated result", async () => {
    stageInRedis({ ...META, truncated: false, rowCount: 5, matchedCount: 5 });
    const res = await page({ offset: 0, limit: 10 });
    expect(res.rows).toHaveLength(5);
    expect(res.continuable).toBe(false);
    expect(res.nextCursor).toBeNull();
  });

  it.each([
    ["no order recorded", { _order: null }],
    ["a handle staged before #1267", { _order: undefined }],
    ["no query to re-run", { sql: null }],
  ])("isn't continuable with %s, and refuses a cursor", async (_l, patch) => {
    stageInRedis({ ...META, ...patch });
    const res = await page({ offset: 0, limit: 10 });
    expect(res.rows).toHaveLength(5);
    expect(res.continuable).toBe(false);
    expect(res.nextCursor).toBeNull();
    expect(mockRunSqlQuery).not.toHaveBeenCalled();
    await expect(page({ cursor: "abc", limit: 5 })).rejects.toMatchObject({
      status: 400,
      code: ApiCode.PORTAL_SQL_HANDLE_CURSOR_INVALID,
    });
  });

  it("refuses an offset past the saved copy", async () => {
    stageInRedis();
    await expect(page({ offset: 6, limit: 5 })).rejects.toMatchObject({
      status: 400,
      code: ApiCode.PORTAL_SQL_INVALID_QUERY,
    });
  });

  it("refuses a cursor for another result", async () => {
    stageInRedis();
    continuation();
    const first = await page({ offset: 0, limit: 5 });
    stageInRedis({
      ...META,
      sql: "SELECT _record_id, n FROM other ORDER BY n",
    });
    await expect(
      page({ cursor: first.nextCursor!, limit: 5 })
    ).rejects.toMatchObject({
      status: 400,
      code: ApiCode.PORTAL_SQL_HANDLE_CURSOR_INVALID,
    });
  });

  it("says which pages re-run the query", async () => {
    stageInRedis();
    const meta = await PortalSqlHandleService.getMeta("qh-p");
    expect(
      PortalSqlHandleService.pageRerunsQuery(meta, { offset: 0, limit: 5 })
    ).toBe(false);
    expect(
      PortalSqlHandleService.pageRerunsQuery(meta, { offset: 3, limit: 5 })
    ).toBe(true);
    expect(
      PortalSqlHandleService.pageRerunsQuery(meta, { cursor: "x", limit: 5 })
    ).toBe(true);
  });

  it("records the saved row count when it stages", async () => {
    mockRunSqlQuery.mockResolvedValueOnce({
      rows: [{ x: 1 }, { x: 2 }],
      truncated: true,
      totalCount: 3,
      appliedOrder: null,
    });
    await PortalSqlHandleService.produce({
      stationId: "s",
      organizationId: "o",
      userId: "u",
      sql: "SELECT x FROM t",
    });
    const metaCall = (
      mockRedisSet.mock.calls as unknown as Array<[string, string]>
    ).find((c) => c[0].endsWith(":meta"));
    expect(JSON.parse(metaCall![1])._savedCount).toBe(2);
  });
});

describe("derived handles: a search or sort over a parent (#1305)", () => {
  const storedMeta = () =>
    mockRedisSet.mock.calls
      .map((c) => (c as unknown as [string, string])[1])
      .map((v) => JSON.parse(v) as unknown)
      .find(
        (v): v is Record<string, unknown> =>
          !!v && !Array.isArray(v) && "_organizationId" in (v as object)
      );
  const stagedRows = () =>
    mockRedisSet.mock.calls
      .map((c) => (c as unknown as [string, string])[1])
      .map((v) => JSON.parse(v) as unknown)
      .filter((v): v is Record<string, unknown>[] => Array.isArray(v))
      .flat();

  const VIEW = {
    view: { search: "acme" },
    parentOrder: null,
    parentContinuable: false,
  };

  it("re-runs the parent's query with the view, as the parent's user, for its pin", async () => {
    const viewSql = `SELECT * FROM (\nSELECT id FROM parcels\n) "_v" WHERE x`;
    mockRunSqlQuery.mockResolvedValueOnce({
      rows: [{ id: 1 }],
      appliedOrder: null,
      viewSql,
    });
    await PortalSqlHandleService.produce({
      stationId: "s",
      organizationId: "o",
      userId: "definer-1",
      sql: "SELECT id FROM parcels",
      portalResultId: "pin-1",
      view: VIEW,
      viewOf: "qh-parent",
    });
    expect(mockRunSqlQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "definer-1",
        sql: "SELECT id FROM parcels",
        view: VIEW,
      })
    );
    expect(storedMeta()).toMatchObject({
      _userId: "definer-1",
      _portalResultId: "pin-1",
      _viewOf: "qh-parent",
      _viewScope: "result",
      // A page past the saved copy re-runs the search, not the parent.
      sql: viewSql,
    });
  });

  describe("a parent with no query to re-run", () => {
    const parentMeta = (truncated: boolean) => ({
      queryHandle: "qh-rows",
      rowCount: 3,
      matchedCount: truncated ? 250_000 : 3,
      matchedCountExact: true,
      schema: [{ name: "name", type: "text" }],
      truncated,
      samplePeek: [],
      sql: null,
      _stationId: "st-1",
      _organizationId: "org-1",
      _userId: "user-1",
      _savedCount: 3,
    });
    const ROWS = [{ name: "beta" }, { name: "Acme" }, { name: "acme co" }];

    function stage(meta: Record<string, unknown>): void {
      mockRedisGet.mockImplementation(async (key: string) => {
        if (key.endsWith(":meta")) return JSON.stringify(meta);
        if (key.endsWith(":batches:0")) return JSON.stringify(ROWS);
        return null;
      });
    }

    it("searches and sorts its saved copy, and says so when that's not all", async () => {
      const parent = parentMeta(true);
      stage(parent);
      const { envelope } = await PortalSqlHandleService.produceViewFromSaved(
        "qh-rows",
        parent,
        { search: "acme", sort: { column: "name", direction: "desc" } }
      );
      expect(mockRunSqlQuery).not.toHaveBeenCalled();
      expect(envelope).toMatchObject({
        rowCount: 2,
        matchedCount: 2,
        matchedCountExact: true,
        truncated: false,
        sql: null,
      });
      expect(stagedRows()).toEqual([{ name: "acme co" }, { name: "Acme" }]);
      expect(storedMeta()).toMatchObject({
        _viewOf: "qh-rows",
        _viewScope: "saved",
        _userId: "user-1",
        _order: null,
      });
    });

    it("covers the whole result when the parent wasn't cut", async () => {
      const parent = parentMeta(false);
      stage(parent);
      await PortalSqlHandleService.produceViewFromSaved("qh-rows", parent, {
        search: "beta",
      });
      expect(storedMeta()).toMatchObject({ _viewScope: "result" });
    });

    it("a page of a saved-copy view says its scope", async () => {
      const parent = parentMeta(true);
      stage({ ...parent, _viewOf: "qh-x", _viewScope: "saved" });
      const meta = await PortalSqlHandleService.getMeta("qh-rows");
      const page = await PortalSqlHandleService.getPage("qh-rows", meta, {
        offset: 0,
        limit: 100,
      });
      expect(page.scope).toBe("saved");
    });
  });
});

describe("PortalSqlHandleService.resolveView (#1305)", () => {
  const PARENT = {
    queryHandle: "qh-parent",
    rowCount: 3,
    matchedCount: 3,
    matchedCountExact: true,
    schema: [{ name: "name", type: "text" }],
    truncated: false,
    samplePeek: [],
    sql: "SELECT name FROM t",
    _stationId: "st-1",
    _organizationId: "org-1",
    _userId: "user-1",
    _order: null,
    _savedCount: 3,
  };
  const VIEW = { search: "acme" };

  // Meta written by `set`, read back by `get`, as Redis would.
  const store = new Map<string, string>();
  beforeEach(() => {
    viewHashes.clear();
    viewLists.clear();
    store.clear();
    mockRedisSet.mockImplementation((async (key: string, value: string) => {
      store.set(key, value);
      return "OK";
    }) as never);
    mockRedisGet.mockImplementation(
      async (key: string) => store.get(key) ?? null
    );
    mockRunSqlQuery.mockResolvedValue({
      rows: [{ name: "acme" }],
      viewSql: "x",
    });
  });

  it("is the parent itself with no view, writing nothing", async () => {
    const out = await PortalSqlHandleService.resolveView(
      "qh-parent",
      PARENT,
      null
    );
    expect(out).toEqual({ handleId: "qh-parent", meta: PARENT });
    expect(mockRunSqlQuery).not.toHaveBeenCalled();
    expect(mockRedisSet).not.toHaveBeenCalled();
  });

  it("builds a view once, then reuses it", async () => {
    const beforeBuild = jest.fn<() => Promise<void>>().mockResolvedValue();
    const first = await PortalSqlHandleService.resolveView(
      "qh-parent",
      PARENT,
      VIEW,
      { beforeBuild }
    );
    const second = await PortalSqlHandleService.resolveView(
      "qh-parent",
      PARENT,
      VIEW,
      { beforeBuild }
    );
    expect(first.handleId).toMatch(/^qh-/);
    expect(first.handleId).not.toBe("qh-parent");
    expect(second.handleId).toBe(first.handleId);
    expect(first.meta).toMatchObject({ _viewOf: "qh-parent" });
    expect(mockRunSqlQuery).toHaveBeenCalledTimes(1);
    expect(beforeBuild).toHaveBeenCalledTimes(1);
    expect(mockPexpire).toHaveBeenCalledWith(
      "portal-sql:handle:qh-parent:views",
      3_600_000
    );
  });

  it("builds once for two requests at the same time", async () => {
    const [a, b] = await Promise.all([
      PortalSqlHandleService.resolveView("qh-parent", PARENT, VIEW),
      PortalSqlHandleService.resolveView("qh-parent", PARENT, VIEW),
    ]);
    expect(a.handleId).toBe(b.handleId);
    expect(mockRunSqlQuery).toHaveBeenCalledTimes(1);
  });

  it("doesn't build when the bucket refuses", async () => {
    const refused = new Error("429");
    await expect(
      PortalSqlHandleService.resolveView("qh-parent", PARENT, VIEW, {
        beforeBuild: async () => {
          throw refused;
        },
      })
    ).rejects.toBe(refused);
    expect(mockRunSqlQuery).not.toHaveBeenCalled();
  });

  it("keeps the 20 newest views, and rebuilds one that was dropped", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 21; i++) {
      ids.push(
        (
          await PortalSqlHandleService.resolveView("qh-parent", PARENT, {
            search: `t${i}`,
          })
        ).handleId
      );
    }
    expect(viewHashes.get("portal-sql:handle:qh-parent:views")?.size).toBe(20);
    expect(
      viewLists.get("portal-sql:handle:qh-parent:views:order")
    ).toHaveLength(20);
    mockRunSqlQuery.mockClear();
    // The oldest was dropped: asking again builds it anew.
    const again = await PortalSqlHandleService.resolveView(
      "qh-parent",
      PARENT,
      {
        search: "t0",
      }
    );
    expect(again.handleId).not.toBe(ids[0]);
    expect(mockRunSqlQuery).toHaveBeenCalledTimes(1);
  });

  it("rebuilds a view whose derived handle expired", async () => {
    const first = await PortalSqlHandleService.resolveView(
      "qh-parent",
      PARENT,
      VIEW
    );
    store.delete(`portal-sql:handle:${first.handleId}:meta`);
    const second = await PortalSqlHandleService.resolveView(
      "qh-parent",
      PARENT,
      VIEW
    );
    expect(second.handleId).not.toBe(first.handleId);
    expect(mockRunSqlQuery).toHaveBeenCalledTimes(2);
  });

  it("searches the saved copy of a parent with no query", async () => {
    store.set(
      "portal-sql:handle:qh-rows:batches:0",
      JSON.stringify([{ name: "acme" }, { name: "beta" }])
    );
    const parent = { ...PARENT, sql: null, _savedCount: 2, rowCount: 2 };
    store.set("portal-sql:handle:qh-rows:meta", JSON.stringify(parent));
    const out = await PortalSqlHandleService.resolveView(
      "qh-rows",
      parent,
      VIEW
    );
    expect(mockRunSqlQuery).not.toHaveBeenCalled();
    expect(out.meta).toMatchObject({ rowCount: 1, _viewOf: "qh-rows" });
  });

  it("refuses a sort by a column the result doesn't have before charging", async () => {
    const beforeBuild = jest.fn<() => Promise<void>>().mockResolvedValue();
    await expect(
      PortalSqlHandleService.resolveView(
        "qh-parent",
        PARENT,
        { sort: { column: "nope", direction: "asc" } },
        { beforeBuild }
      )
    ).rejects.toMatchObject({
      code: ApiCode.PORTAL_SQL_INVALID_QUERY,
      message: "Can't sort by nope: it isn't a column of this result.",
    });
    expect(beforeBuild).not.toHaveBeenCalled();
    expect(mockRunSqlQuery).not.toHaveBeenCalled();
  });

  it("refuses a sort by a name the result has twice before charging", async () => {
    const beforeBuild = jest.fn<() => Promise<void>>().mockResolvedValue();
    // `schema` comes from the first row, which holds a name once; the
    // result's real columns say it twice.
    const parent = {
      ...PARENT,
      schema: [{ name: "id", type: "text" }],
      _columns: ["id", "id"],
    };
    await expect(
      PortalSqlHandleService.resolveView(
        "qh-parent",
        parent,
        { sort: { column: "id", direction: "asc" } },
        { beforeBuild }
      )
    ).rejects.toMatchObject({
      message:
        "Can't sort by id: the result has more than one column by that name.",
    });
    expect(beforeBuild).not.toHaveBeenCalled();
  });

  it("refuses a sort on a result with no rows before charging", async () => {
    const beforeBuild = jest.fn<() => Promise<void>>().mockResolvedValue();
    const parent = { ...PARENT, schema: [], rowCount: 0, _columns: ["name"] };
    await expect(
      PortalSqlHandleService.resolveView(
        "qh-parent",
        parent,
        { sort: { column: "nope", direction: "asc" } },
        { beforeBuild }
      )
    ).rejects.toMatchObject({ code: ApiCode.PORTAL_SQL_INVALID_QUERY });
    expect(beforeBuild).not.toHaveBeenCalled();
  });

  it("leaves a handle with no column list to the build's check", async () => {
    const beforeBuild = jest.fn<() => Promise<void>>().mockResolvedValue();
    const parent = { ...PARENT, schema: [], rowCount: 0 };
    await PortalSqlHandleService.resolveView(
      "qh-parent",
      parent,
      { sort: { column: "name", direction: "asc" } },
      { beforeBuild }
    );
    expect(beforeBuild).toHaveBeenCalledTimes(1);
  });

  it("stores the result's column names on the handle", async () => {
    mockRunSqlQuery.mockResolvedValueOnce({
      rows: [{ id: 2 }],
      resultColumns: ["id", "id"],
    });
    const out = await PortalSqlHandleService.resolveView(
      "qh-parent",
      PARENT,
      VIEW
    );
    expect(out.meta).toMatchObject({ _columns: ["id", "id"] });
  });

  it("charges and builds a sort by a column the result has", async () => {
    const beforeBuild = jest.fn<() => Promise<void>>().mockResolvedValue();
    await PortalSqlHandleService.resolveView(
      "qh-parent",
      PARENT,
      { sort: { column: "name", direction: "desc" } },
      { beforeBuild }
    );
    expect(beforeBuild).toHaveBeenCalledTimes(1);
    expect(mockRunSqlQuery).toHaveBeenCalledTimes(1);
  });

  it("refuses a sort by a column a saved copy doesn't have", async () => {
    const parent = { ...PARENT, sql: null };
    await expect(
      PortalSqlHandleService.resolveView("qh-rows", parent, {
        sort: { column: "nope", direction: "asc" },
      })
    ).rejects.toMatchObject({ code: ApiCode.PORTAL_SQL_INVALID_QUERY });
  });
});
