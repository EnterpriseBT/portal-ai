/**
 * Integration tests for `googleSheetsAdapter.syncInstance`.
 *
 * The watermark behavior demands real SQL — this is a full integration
 * suite that seeds an instance + plan + records and walks through the
 * three sync delta cases (added / updated / removed) plus the guard,
 * the lastSyncAt update, and the multi-entity per-instance shape.
 */

import {
  jest,
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
} from "@jest/globals";
import crypto from "crypto";
import { drizzle } from "drizzle-orm/postgres-js";
import { and, eq, isNull, sql } from "drizzle-orm";
import postgres from "postgres";

import type { LayoutPlan } from "@portalai/core/contracts";

import * as schema from "../../../db/schema/index.js";
import {
  generateId,
  seedUserAndOrg,
  teardownOrg,
} from "../utils/application.util.js";

const AUTH0_ID = "auth0|gsheets-sync-test-user";

// In-memory Redis shim — the workbook cache + access-token cache both
// route through getRedisClient. We don't use the cache for sync (sync
// fetches fresh from Google), but the access-token cache reads from
// Redis even when getOrRefresh is mocked elsewhere — so the shim is
// still required to avoid a real Redis connection.
const redisStore = new Map<string, string>();
jest.unstable_mockModule("../../../utils/redis.util.js", () => ({
  // The queue modules the adapter imports build their connection here.
  redisConnection: () => ({
    url: process.env.REDIS_URL!,
    maxRetriesPerRequest: null,
  }),
  getRedisClient: () => ({
    set: async (key: string, value: string): Promise<"OK"> => {
      redisStore.set(key, value);
      return "OK";
    },
    get: async (key: string): Promise<string | null> =>
      redisStore.get(key) ?? null,
    del: async (key: string): Promise<number> => {
      const existed = redisStore.delete(key);
      return existed ? 1 : 0;
    },
  }),
  closeRedis: async () => undefined,
}));

// Encryption key so credentials encrypt/decrypt round-trip.
const TEST_ENCRYPTION_KEY = crypto.randomBytes(32).toString("base64");

// Mock the access-token cache so we never touch Google's OAuth.
const getOrRefreshMock = jest.fn<(id: string) => Promise<string>>();
jest.unstable_mockModule(
  "../../../services/google-access-token-cache.service.js",
  () => ({
    GoogleAccessTokenCacheService: { getOrRefresh: getOrRefreshMock },
  })
);

// Capture global fetch for the spreadsheets.get call inside
// fetchWorkbookForSync. The adapter always uses the default fetch —
// no injection seam at the adapter call site — so we patch globalThis.fetch.
const fetchMock = jest.fn<typeof fetch>();
const originalFetch = globalThis.fetch;

const { environment } = await import("../../../environment.js");
environment.ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;

const { googleSheetsAdapter } =
  await import("../../../adapters/google-sheets/google-sheets.adapter.js");
const { DbService } = await import("../../../services/db.service.js");

const {
  connectorInstances,
  connectorDefinitions,
  connectorInstanceLayoutPlans,
  connectorEntities,
  entityRecords,
  columnDefinitions,
} = schema;

type Db = ReturnType<typeof drizzle>;

const now = Date.now();

function makePlan(opts: {
  emailColumnDefinitionId: string;
  nameColumnDefinitionId: string;
  identityKind?: "column" | "rowPosition";
  /** #1458: fields to override on the plan's one region. */
  region?: Record<string, unknown>;
}): LayoutPlan {
  const identity =
    opts.identityKind === "rowPosition"
      ? { kind: "rowPosition" as const, confidence: 0.3 }
      : {
          kind: "column" as const,
          sourceLocator: {
            kind: "column" as const,
            sheet: "Sheet1",
            col: 1,
          },
          confidence: 0.9,
        };
  return {
    planVersion: "1.0.0",
    workbookFingerprint: {
      sheetNames: ["Sheet1"],
      dimensions: { Sheet1: { rows: 3, cols: 2 } },
      anchorCells: [{ sheet: "Sheet1", row: 1, col: 1, value: "email" }],
    },
    regions: [
      {
        id: "r1",
        sheet: "Sheet1",
        bounds: { startRow: 1, startCol: 1, endRow: 3, endCol: 2 },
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
        columnBindings: [
          {
            sourceLocator: { kind: "byHeaderName", axis: "row", name: "email" },
            columnDefinitionId: opts.emailColumnDefinitionId,
            confidence: 0.9,
          },
          {
            sourceLocator: { kind: "byHeaderName", axis: "row", name: "name" },
            columnDefinitionId: opts.nameColumnDefinitionId,
            confidence: 0.9,
          },
        ],
        skipRules: [],
        drift: {
          headerShiftRows: 0,
          addedColumns: "halt",
          removedColumns: { max: 0, action: "halt" },
        },
        confidence: { region: 0.9, aggregate: 0.9 },
        warnings: [],
        ...opts.region,
      },
    ],
    confidence: { overall: 0.9, perRegion: { r1: 0.9 } },
  } as unknown as LayoutPlan;
}

/** Mocks the Sheets API's `spreadsheets.get` response. */
function mockSheetsApiResponse(
  rows: { email: string; name: string }[],
  sheetTitle = "Sheet1"
) {
  const rowData = [
    {
      values: [
        { effectiveValue: { stringValue: "email" }, formattedValue: "email" },
        { effectiveValue: { stringValue: "name" }, formattedValue: "name" },
      ],
    },
    ...rows.map((r) => ({
      values: [
        { effectiveValue: { stringValue: r.email }, formattedValue: r.email },
        { effectiveValue: { stringValue: r.name }, formattedValue: r.name },
      ],
    })),
  ];
  return {
    properties: { title: "People" },
    sheets: [
      {
        properties: {
          title: sheetTitle,
          gridProperties: { rowCount: 1 + rows.length, columnCount: 2 },
        },
        data: [{ startRow: 0, startColumn: 0, rowData }],
      },
    ],
  };
}

function mockFetchResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

async function seedColumnDefinition(
  db: Db,
  organizationId: string,
  key: string
): Promise<string> {
  const id = generateId();
  await db.insert(columnDefinitions).values({
    id,
    organizationId,
    key,
    label: key.charAt(0).toUpperCase() + key.slice(1),
    type: "string",
    description: null,
    validationPattern: null,
    validationMessage: null,
    canonicalFormat: null,
    system: false,
    enumValues: null,
    referenceEntityKey: null,
    referenceFieldKey: null,
    created: now,
    createdBy: "test",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
  } as never);
  return id;
}

describe("googleSheetsAdapter.syncInstance", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: Db;
  let organizationId: string;
  let userId: string;
  let connectorDefinitionId: string;

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 1 });
    db = drizzle(connection, { schema });
    redisStore.clear();
    fetchMock.mockReset();
    getOrRefreshMock.mockReset();
    getOrRefreshMock.mockResolvedValue("ya29.access");
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await teardownOrg(db);
    const seed = await seedUserAndOrg(db, AUTH0_ID);
    organizationId = seed.organizationId;
    userId = seed.userId;

    connectorDefinitionId = generateId();
    await db.insert(connectorDefinitions).values({
      id: connectorDefinitionId,
      slug: "google-sheets",
      display: "Google Sheets",
      category: "File-based",
      authType: "oauth2",
      configSchema: {},
      capabilityFlags: { sync: true, read: true, write: false, push: false },
      isActive: true,
      version: "1.0.0",
      created: now,
      createdBy: "test",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    } as never);
  });

  afterEach(async () => {
    globalThis.fetch = originalFetch;
    await connection.end();
  });

  /** Seed a connector instance + plan + initial records (post-commit state). */
  async function seedCommittedInstance(opts: {
    rows: { email: string; name: string }[];
    identityKind?: "column" | "rowPosition";
    instanceLastErrorMessage?: string | null;
    region?: Record<string, unknown>;
  }): Promise<{
    instance: schema.ConnectorInstanceSelect;
    planId: string;
    entityId: string;
    emailColumnDefinitionId: string;
    nameColumnDefinitionId: string;
  }> {
    const emailColumnDefinitionId = await seedColumnDefinition(
      db,
      organizationId,
      "email"
    );
    const nameColumnDefinitionId = await seedColumnDefinition(
      db,
      organizationId,
      "name"
    );

    const instanceId = generateId();
    await db.insert(connectorInstances).values({
      id: instanceId,
      connectorDefinitionId,
      organizationId,
      name: "GS sync test",
      status: "active" as const,
      config: { spreadsheetId: "1abc", title: "People", fetchedAt: now },
      credentials: null,
      lastSyncAt: null,
      lastErrorMessage: opts.instanceLastErrorMessage ?? null,
      enabledCapabilityFlags: null,
      created: now,
      createdBy: "test",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    } as never);

    const planId = generateId();
    await db.insert(connectorInstanceLayoutPlans).values({
      id: planId,
      connectorInstanceId: instanceId,
      planVersion: "1.0.0",
      revisionTag: null,
      plan: makePlan({
        emailColumnDefinitionId,
        nameColumnDefinitionId,
        identityKind: opts.identityKind,
        region: opts.region,
      }) as never,
      interpretationTrace: null,
      supersededBy: null,
      created: now,
      createdBy: "test",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    } as never);

    const entityId = generateId();
    await db.insert(connectorEntities).values({
      id: entityId,
      organizationId,
      connectorInstanceId: instanceId,
      key: "people",
      label: "People",
      created: now,
      createdBy: "test",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    } as never);

    // Seed initial records as if commit had already run, with an early
    // syncedAt so the sync's watermark is unambiguously "after" them.
    const initialSyncedAt = now - 1000;
    for (const row of opts.rows) {
      await db.insert(entityRecords).values({
        id: generateId(),
        organizationId,
        connectorEntityId: entityId,
        data: { email: row.email, name: row.name },
        normalizedData: { email: row.email, name: row.name },
        sourceId: row.email,
        checksum: `cs:${row.email}:${row.name}`,
        syncedAt: initialSyncedAt,
        origin: "sync",
        validationErrors: null,
        isValid: true,
        created: initialSyncedAt,
        createdBy: "test",
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      } as never);
    }

    const [instance] = await db
      .select()
      .from(connectorInstances)
      .where(eq(connectorInstances.id, instanceId));
    return {
      instance: instance!,
      planId,
      entityId,
      emailColumnDefinitionId,
      nameColumnDefinitionId,
    };
  }

  it("syncs successfully when the plan has rowPosition-identity regions (advisory, not blocking)", async () => {
    // Sync proceeds and produces the
    // synthetic `row-{n}` source ids; the warning surfaces in
    // `assertSyncEligibility` as `identityWarnings` for the UI banner.
    const { instance } = await seedCommittedInstance({
      rows: [],
      identityKind: "rowPosition",
    });

    fetchMock.mockResolvedValueOnce(
      mockFetchResponse(
        mockSheetsApiResponse([
          { email: "alice@example.com", name: "Alice" },
          { email: "bob@example.com", name: "Bob" },
        ])
      )
    );

    const result = await googleSheetsAdapter.syncInstance!(instance, userId);
    expect(result.recordCounts.created).toBe(2);
    expect(result.recordCounts.deleted).toBe(0);
    expect(fetchMock).toHaveBeenCalled();
  });

  it("on rowPosition, surfaces identityWarnings on the eligibility check (advisory channel)", async () => {
    const { instance } = await seedCommittedInstance({
      rows: [],
      identityKind: "rowPosition",
    });

    const eligibility =
      await googleSheetsAdapter.assertSyncEligibility!(instance);
    expect(eligibility.ok).toBe(true);
    expect(eligibility.identityWarnings).toEqual([{ regionId: "r1" }]);
  });

  it("updates lastSyncAt + clears lastErrorMessage on success", async () => {
    // rowPosition identity avoids the always-on identity-drift gate
    // firing on a sparse fixture (1 data row vs. fingerprint's 3
    // rows) — that's not the behavior under test here, just an
    // incidental side-effect of how `seedCommittedInstance`
    // composes the workbook fingerprint.
    const { instance } = await seedCommittedInstance({
      rows: [{ email: "alice@example.com", name: "Alice" }],
      identityKind: "rowPosition",
      instanceLastErrorMessage: "stale error from a prior run",
    });

    fetchMock.mockResolvedValueOnce(
      mockFetchResponse(
        mockSheetsApiResponse([{ email: "alice@example.com", name: "Alice" }])
      )
    );

    const beforeSync = Date.now();
    await googleSheetsAdapter.syncInstance!(instance, userId);

    const [after] = await db
      .select()
      .from(connectorInstances)
      .where(eq(connectorInstances.id, instance.id));
    expect(after?.lastSyncAt).not.toBeNull();
    expect(after!.lastSyncAt!).toBeGreaterThanOrEqual(beforeSync);
    expect(after?.lastErrorMessage).toBeNull();
  });

  // #805: Postgres can't store U+0000, so a remote cell holding one failed the
  // whole sync at the jsonb write. Sync now strips it and reports the count.
  it("syncs a cell containing U+0000, stores it stripped and reports the count", async () => {
    const { instance, entityId } = await seedCommittedInstance({
      rows: [{ email: "alice@example.com", name: "Alice" }],
      identityKind: "rowPosition",
    });

    fetchMock.mockResolvedValueOnce(
      mockFetchResponse(
        mockSheetsApiResponse([
          { email: "alice@example.com", name: "Al\u0000ice" },
        ])
      )
    );

    const result = await googleSheetsAdapter.syncInstance!(instance, userId);

    // One cell (its value and formatted raw text count once).
    expect(result.nulStrippedValues).toBe(1);
    const rows = await db
      .select()
      .from(entityRecords)
      .where(eq(entityRecords.connectorEntityId, entityId));
    const alice = rows.find((r) => r.sourceId === "row-2" && !r.deleted);
    expect(alice?.data).toEqual({ email: "alice@example.com", name: "Alice" });
  });

  // #1009: the sheet shrank under the stored region (it ends at row 3; the
  // sheet now has 2 rows). The overhang replays as blank: the sync completes,
  // isn't halted by the overhang's blank identity cells, and says so. The
  // region still read a record, so it isn't reported emptied (#1458).
  it("syncs a sheet that shrank under its region, and reports the overhang", async () => {
    const { instance, entityId } = await seedCommittedInstance({
      rows: [
        { email: "alice@example.com", name: "Alice" },
        { email: "bob@example.com", name: "Bob" },
      ],
    });

    fetchMock.mockResolvedValueOnce(
      mockFetchResponse(
        mockSheetsApiResponse([{ email: "alice@example.com", name: "Alice" }])
      )
    );

    const result = await googleSheetsAdapter.syncInstance!(instance, userId);

    expect(result.replayWarnings).toEqual([
      {
        kind: "bounds-overflow",
        regionId: "r1",
        sheet: "Sheet1",
        targetEntityDefinitionId: "people",
        bounds: { startRow: 1, startCol: 1, endRow: 3, endCol: 2 },
        sheetLastRow: 2,
        sheetLastCol: 2,
        recordsAxis: "row",
        // The entity's stored label: a sync keeps it (#1480).
        targetEntityLabel: "People",
      },
    ]);
    expect(result).not.toHaveProperty("replayWarningsOmitted");
    const live = (
      await db
        .select()
        .from(entityRecords)
        .where(eq(entityRecords.connectorEntityId, entityId))
    ).filter((r) => !r.deleted);
    expect(live.map((r) => (r.data as { email: string }).email)).toEqual([
      "alice@example.com",
    ]);
  });

  // #1458: a sheet emptied at the source left every record in place, because
  // a region with no rows produced no entity for the sync to reap.
  it("removes every record when the sheet has been emptied", async () => {
    const { instance, entityId } = await seedCommittedInstance({
      rows: [
        { email: "alice@example.com", name: "Alice" },
        { email: "bob@example.com", name: "Bob" },
      ],
    });
    fetchMock.mockResolvedValueOnce(
      mockFetchResponse(mockSheetsApiResponse([]))
    );

    const result = await googleSheetsAdapter.syncInstance!(instance, userId);

    expect(result.recordCounts.deleted).toBe(2);
    // The result names the region and what it lost, for the sync's toast.
    expect(result.replayWarnings).toEqual([
      expect.objectContaining({
        kind: "records-emptied",
        regionId: "r1",
        targetEntityLabel: "People",
        recordsRemoved: 2,
      }),
    ]);
    const live = (
      await db
        .select()
        .from(entityRecords)
        .where(eq(entityRecords.connectorEntityId, entityId))
    ).filter((r) => !r.deleted);
    expect(live).toHaveLength(0);
  });

  // #1458: a missing tab is a plan problem the #1009 warning reports; its
  // records stay until the user fixes the plan.
  it("keeps the records when the sheet is gone, and reports it", async () => {
    const { instance, entityId } = await seedCommittedInstance({
      rows: [
        { email: "alice@example.com", name: "Alice" },
        { email: "bob@example.com", name: "Bob" },
      ],
    });
    fetchMock.mockResolvedValueOnce(
      mockFetchResponse(
        mockSheetsApiResponse(
          [{ email: "alice@example.com", name: "Alice" }],
          "Renamed"
        )
      )
    );

    const result = await googleSheetsAdapter.syncInstance!(instance, userId);

    expect(result.recordCounts.deleted).toBe(0);
    expect(result.replayWarnings?.map((w) => w.kind)).toEqual([
      "sheet-missing",
    ]);
    const live = (
      await db
        .select()
        .from(entityRecords)
        .where(eq(entityRecords.connectorEntityId, entityId))
    ).filter((r) => !r.deleted);
    expect(live).toHaveLength(2);
  });

  // #1458 (help FAQ): every line of a region deleted while its sheet keeps
  // data above it. The region now sits wholly past the sheet's last row, so
  // it reads nothing and its records are removed, like an emptied sheet.
  it("removes a region's records when its lines are gone but the sheet still has data", async () => {
    const { instance, entityId } = await seedCommittedInstance({
      rows: [
        { email: "alice@example.com", name: "Alice" },
        { email: "bob@example.com", name: "Bob" },
      ],
      region: {
        bounds: { startRow: 4, startCol: 1, endRow: 6, endCol: 2 },
        headerStrategyByAxis: {
          row: {
            kind: "row",
            locator: { kind: "row", sheet: "Sheet1", row: 4 },
            confidence: 0.95,
          },
        },
      },
    });
    const cell = (v: string) => ({
      effectiveValue: { stringValue: v },
      formattedValue: v,
    });
    fetchMock.mockResolvedValueOnce(
      mockFetchResponse({
        properties: { title: "People" },
        sheets: [
          {
            properties: {
              title: "Sheet1",
              gridProperties: { rowCount: 2, columnCount: 2 },
            },
            data: [
              {
                startRow: 0,
                startColumn: 0,
                rowData: [
                  { values: [cell("Team"), cell("Notes")] },
                  { values: [cell("Ops"), cell("kept")] },
                ],
              },
            ],
          },
        ],
      })
    );

    const result = await googleSheetsAdapter.syncInstance!(instance, userId);

    expect(result.recordCounts.deleted).toBe(2);
    expect(result.replayWarnings).toEqual([
      expect.objectContaining({
        kind: "records-emptied",
        regionId: "r1",
        recordsRemoved: 2,
      }),
    ]);
    const live = (
      await db
        .select()
        .from(entityRecords)
        .where(eq(entityRecords.connectorEntityId, entityId))
    ).filter((r) => !r.deleted);
    expect(live).toHaveLength(0);
  });

  // #1458: a header-only region interprets to a rowPosition key; with its
  // Extent set to grow, the first sync that finds rows reads them, and the
  // key-change gate doesn't halt it.
  it("reads rows a header-only region's sheet gains, without a key-change halt", async () => {
    const { instance, entityId } = await seedCommittedInstance({
      rows: [],
      identityKind: "rowPosition",
      region: {
        bounds: { startRow: 1, startCol: 1, endRow: 1, endCol: 2 },
        recordAxisTerminator: { kind: "untilBlank", consecutiveBlanks: 2 },
      },
    });
    fetchMock.mockResolvedValueOnce(
      mockFetchResponse(
        mockSheetsApiResponse([
          { email: "alice@example.com", name: "Alice" },
          { email: "alice@example.com", name: "Alice again" },
        ])
      )
    );

    const result = await googleSheetsAdapter.syncInstance!(instance, userId);

    expect(result.recordCounts.created).toBe(2);
    const live = (
      await db
        .select()
        .from(entityRecords)
        .where(eq(entityRecords.connectorEntityId, entityId))
    ).filter((r) => !r.deleted);
    expect(live).toHaveLength(2);
  });

  it("calls progress with monotonically-increasing percents through 100", async () => {
    const { instance } = await seedCommittedInstance({
      rows: [{ email: "alice@example.com", name: "Alice" }],
      identityKind: "rowPosition",
    });
    fetchMock.mockResolvedValueOnce(
      mockFetchResponse(
        mockSheetsApiResponse([{ email: "alice@example.com", name: "Alice" }])
      )
    );

    const calls: number[] = [];
    await googleSheetsAdapter.syncInstance!(instance, userId, {
      progress: (u: { percent?: number }) => calls.push(u.percent!),
    });

    expect(calls.length).toBeGreaterThan(2);
    expect(calls[0]).toBe(0);
    expect(calls[calls.length - 1]).toBe(100);
    for (let i = 1; i < calls.length; i++) {
      expect(calls[i]).toBeGreaterThanOrEqual(calls[i - 1]!);
    }
  });

  it("on rowPosition sync, a row swap produces updates (sourceIds tied to row position)", async () => {
    // Demonstrates the trade-off the user has accepted: rowPosition
    // assigns synthetic ids tied to sheet position. Swapping two rows
    // updates both records (their source_ids are unchanged but contents
    // differ); inserting/deleting a row would cause reap+recreate on
    // every shifted row. This is the central reason for the soft banner
    // in Phase C — the user accepts position-based identity at commit.
    const { instance } = await seedCommittedInstance({
      rows: [],
      identityKind: "rowPosition",
    });

    fetchMock.mockResolvedValueOnce(
      mockFetchResponse(
        mockSheetsApiResponse([
          { email: "alice@example.com", name: "Alice" },
          { email: "bob@example.com", name: "Bob" },
        ])
      )
    );
    const first = await googleSheetsAdapter.syncInstance!(instance, userId);
    expect(first.recordCounts.created).toBe(2);

    // Second sync: rows reordered (Bob now first). Synthetic ids "row-2"
    // and "row-3" both produce different field-checksums than the prior
    // committed records, so the upsert finds them and writes updates.
    // The watermark reaper runs against `synced_at < runStartedAt`, so
    // unchanged rows under the new shape are not reaped.
    fetchMock.mockResolvedValueOnce(
      mockFetchResponse(
        mockSheetsApiResponse([
          { email: "bob@example.com", name: "Bob" },
          { email: "alice@example.com", name: "Alice" },
        ])
      )
    );
    const second = await googleSheetsAdapter.syncInstance!(instance, userId);
    expect(second.recordCounts.created).toBe(0);
    expect(second.recordCounts.updated).toBe(2);
    expect(second.recordCounts.deleted).toBe(0);

    // Sanity: lastSyncAt updated.
    const [after] = await db
      .select()
      .from(connectorInstances)
      .where(eq(connectorInstances.id, instance.id));
    expect(after?.lastSyncAt).not.toBeNull();
  });

  it("does NOT reap unchanged rows — bumps their syncedAt to the run watermark", async () => {
    // Reproduces the production bug where the second sync against an
    // unmodified workbook reported "N unchanged, N removed" — i.e. every
    // record the user already had was detected as unchanged (no
    // checksum delta) but then immediately reaped by the watermark
    // sweep because its `synced_at` didn't advance past the run start.
    // Run a first sync to seed `entity_records` via the real commit
    // pipeline — that's the only way to land them with a checksum that
    // matches what the next replay() will compute, which in turn is the
    // only way the second sync will classify them as `unchanged`.
    const { instance, entityId } = await seedCommittedInstance({ rows: [] });
    fetchMock.mockResolvedValueOnce(
      mockFetchResponse(
        mockSheetsApiResponse([
          { email: "alice@example.com", name: "Alice" },
          { email: "bob@example.com", name: "Bob" },
        ])
      )
    );
    await googleSheetsAdapter.syncInstance!(instance, userId);

    const liveBefore = await db
      .select()
      .from(entityRecords)
      .where(
        and(
          eq(entityRecords.connectorEntityId, entityId),
          isNull(entityRecords.deleted)
        )
      );
    expect(liveBefore).toHaveLength(2);
    const syncedAtBefore = liveBefore[0]!.syncedAt;

    // Second sync against the SAME workbook — every row should classify
    // as unchanged (same checksum as the rows we just committed).
    fetchMock.mockResolvedValueOnce(
      mockFetchResponse(
        mockSheetsApiResponse([
          { email: "alice@example.com", name: "Alice" },
          { email: "bob@example.com", name: "Bob" },
        ])
      )
    );
    const out = await googleSheetsAdapter.syncInstance!(instance, userId);

    // The user's bug: this came back as `0 added, 0 updated, 2
    // unchanged, 2 removed` — every unchanged row was reaped because
    // its `synced_at` didn't advance past the run watermark.
    expect(out.recordCounts.deleted).toBe(0);
    expect(out.recordCounts.unchanged).toBe(2);

    const liveAfter = await db
      .select()
      .from(entityRecords)
      .where(
        and(
          eq(entityRecords.connectorEntityId, entityId),
          isNull(entityRecords.deleted)
        )
      );
    expect(liveAfter).toHaveLength(2);
    // Every survivor's `synced_at` advanced past the prior sync.
    for (const row of liveAfter) {
      expect(row.syncedAt).toBeGreaterThan(syncedAtBefore);
    }
  });

  it("resurrects soft-deleted records on the same (connector_entity_id, source_id) instead of duplicate-key-erroring", async () => {
    // Reproduces the production bug where the user manually cleared all
    // records for an entity (soft-deleting them) and then triggered a
    // sync. Without resurrection logic, the upsert collides on the
    // primary key because the partial unique index `WHERE deleted IS
    // NULL` doesn't match the soft-deleted row but the bulk INSERT
    // reuses its id.
    //
    // Column-identity (email) is necessary for this test: the seed
    // helper inserts records with `sourceId = row.email`, and the
    // resurrect path matches on (connector_entity_id, source_id). To
    // make column identity NOT trip the always-on identity-drift
    // gate, provide TWO data rows so the plan's `bounds: endRow: 3`
    // (= header + 2 data rows) is fully populated — no past-bounds
    // blanks in the identity column for `detect-identity` to flag.
    const { instance, entityId } = await seedCommittedInstance({
      rows: [
        { email: "alice@example.com", name: "Alice" },
        { email: "bob@example.com", name: "Bob" },
      ],
    });

    // Fetch alice's row so we can assert its id is preserved.
    const [aliceRow] = await db
      .select()
      .from(entityRecords)
      .where(
        and(
          eq(entityRecords.connectorEntityId, entityId),
          eq(entityRecords.sourceId, "alice@example.com")
        )
      );
    const originalId = aliceRow!.id;

    // Soft-delete alice (mirrors a single-record "clear" via the API).
    await db
      .update(entityRecords)
      .set({ deleted: Date.now(), deletedBy: userId })
      .where(eq(entityRecords.id, originalId));

    // Sync against the same workbook — the source still has both rows.
    fetchMock.mockResolvedValueOnce(
      mockFetchResponse(
        mockSheetsApiResponse([
          { email: "alice@example.com", name: "Alice" },
          { email: "bob@example.com", name: "Bob" },
        ])
      )
    );

    const out = await googleSheetsAdapter.syncInstance!(instance, userId);

    // alice's soft-deleted row is resurrected — same id, deleted cleared
    // — no duplicate-key error.
    expect(out).toBeDefined();

    const liveAlice = await db
      .select()
      .from(entityRecords)
      .where(
        and(
          eq(entityRecords.connectorEntityId, entityId),
          eq(entityRecords.sourceId, "alice@example.com"),
          isNull(entityRecords.deleted)
        )
      );
    expect(liveAlice).toHaveLength(1); // resurrected, not duplicated
    expect(liveAlice[0]?.id).toBe(originalId); // same id preserved
    expect(liveAlice[0]?.deleted).toBeNull();
    expect(liveAlice[0]?.deletedBy).toBeNull();
  });

  // #1470: a deleted record the sync is bringing back can be purged between
  // the sync reading it and writing it. The sync adds it again, as a new
  // record with its table row, and counts it as created.
  it("adds a returning record that was purged meanwhile again, with its table row, counted as created", async () => {
    const { instance, entityId } = await seedCommittedInstance({
      rows: [
        { email: "alice@example.com", name: "Alice" },
        { email: "bob@example.com", name: "Bob" },
      ],
    });
    const [aliceRow] = await db
      .select()
      .from(entityRecords)
      .where(
        and(
          eq(entityRecords.connectorEntityId, entityId),
          eq(entityRecords.sourceId, "alice@example.com")
        )
      );
    const aliceId = aliceRow!.id;
    await db
      .update(entityRecords)
      .set({ deleted: Date.now(), deletedBy: userId })
      .where(eq(entityRecords.id, aliceId));

    const repo = DbService.repository.entityRecords;
    const original = repo.bulkResurrect.bind(repo);
    let purged = false;
    const spy = jest
      .spyOn(repo, "bulkResurrect")
      .mockImplementation(async (payloads, client) => {
        // Stands in for a purge that committed after the sync read the
        // record: by the time the sync writes, the record is gone.
        await (client as Db).execute(
          sql`DELETE FROM entity_records WHERE id = ${aliceId}`
        );
        purged = true;
        return original(payloads, client);
      });
    let out!: Awaited<
      ReturnType<NonNullable<typeof googleSheetsAdapter.syncInstance>>
    >;
    try {
      fetchMock.mockResolvedValueOnce(
        mockFetchResponse(
          mockSheetsApiResponse([
            { email: "alice@example.com", name: "Alice" },
            { email: "bob@example.com", name: "Bob" },
          ])
        )
      );
      out = await googleSheetsAdapter.syncInstance!(instance, userId);
    } finally {
      spy.mockRestore();
    }
    expect(purged).toBe(true);
    expect(out.recordCounts.created).toBe(1);

    const live = await db
      .select({ id: entityRecords.id, sourceId: entityRecords.sourceId })
      .from(entityRecords)
      .where(
        and(
          eq(entityRecords.connectorEntityId, entityId),
          isNull(entityRecords.deleted)
        )
      );
    expect(live.map((r) => r.sourceId).sort()).toEqual([
      "alice@example.com",
      "bob@example.com",
    ]);
    const alice = live.find((r) => r.sourceId === "alice@example.com")!;
    expect(alice.id).not.toBe(aliceId);
    const wide = (await db.execute(
      sql.raw(
        `SELECT "entity_record_id" AS id, "source_id" FROM "er__${entityId}" ORDER BY "source_id"`
      )
    )) as unknown as Array<{ id: string; source_id: string }>;
    expect(wide).toEqual(
      [...live]
        .sort((a, b) => a.sourceId.localeCompare(b.sourceId))
        .map((r) => ({ id: r.id, source_id: r.sourceId }))
    );
  });

  // #1442: a write after a delete adds a new record under the key, so a key
  // can hold a live record and a deleted one. The sync fills the live one and
  // leaves the deleted one deleted; bringing it back collided with the live
  // record and failed the whole sync.
  it("fills the live record when a key also holds a deleted one", async () => {
    const { instance, entityId } = await seedCommittedInstance({
      rows: [
        { email: "alice@example.com", name: "Alice" },
        { email: "bob@example.com", name: "Bob" },
      ],
    });
    const [liveAlice] = await db
      .select()
      .from(entityRecords)
      .where(
        and(
          eq(entityRecords.connectorEntityId, entityId),
          eq(entityRecords.sourceId, "alice@example.com")
        )
      );
    // Inserted after the live record, so it is read after it too.
    const deletedId = generateId();
    await db.insert(entityRecords).values({
      id: deletedId,
      organizationId,
      connectorEntityId: entityId,
      data: { email: "alice@example.com", name: "Old Alice" },
      sourceId: "alice@example.com",
      checksum: "cs:old-alice",
      syncedAt: now - 2000,
      origin: "sync",
      validationErrors: null,
      isValid: true,
      created: now - 2000,
      createdBy: "test",
      updated: null,
      updatedBy: null,
      deleted: now - 1500,
      deletedBy: userId,
    } as never);

    fetchMock.mockResolvedValueOnce(
      mockFetchResponse(
        mockSheetsApiResponse([
          { email: "alice@example.com", name: "Alice Renamed" },
          { email: "bob@example.com", name: "Bob" },
        ])
      )
    );

    await googleSheetsAdapter.syncInstance!(instance, userId);

    const alices = await db
      .select()
      .from(entityRecords)
      .where(
        and(
          eq(entityRecords.connectorEntityId, entityId),
          eq(entityRecords.sourceId, "alice@example.com")
        )
      );
    const live = alices.filter((r) => r.deleted === null);
    expect(live.map((r) => r.id)).toEqual([liveAlice!.id]);
    expect(live[0]?.data).toMatchObject({ name: "Alice Renamed" });
    expect(alices.find((r) => r.id === deletedId)?.deleted).not.toBeNull();
  });

  // #968: a resurrected record is coerced like any other. "Alice" can't be a
  // number, so it's stored null and the record is invalid, not a 22P02.
  it("coerces a resurrected record's values and marks it invalid when one doesn't parse", async () => {
    const { instance, entityId, nameColumnDefinitionId } =
      await seedCommittedInstance({
        rows: [
          { email: "alice@example.com", name: "Alice" },
          { email: "bob@example.com", name: "Bob" },
        ],
      });
    await db
      .update(schema.columnDefinitions)
      .set({ type: "number" })
      .where(eq(schema.columnDefinitions.id, nameColumnDefinitionId));
    await db
      .update(entityRecords)
      .set({ deleted: Date.now(), deletedBy: userId })
      .where(
        and(
          eq(entityRecords.connectorEntityId, entityId),
          eq(entityRecords.sourceId, "alice@example.com")
        )
      );
    fetchMock.mockResolvedValueOnce(
      mockFetchResponse(
        mockSheetsApiResponse([
          { email: "alice@example.com", name: "Alice" },
          { email: "bob@example.com", name: "Bob" },
        ])
      )
    );

    await googleSheetsAdapter.syncInstance!(instance, userId);

    const [alice] = await db
      .select()
      .from(entityRecords)
      .where(
        and(
          eq(entityRecords.connectorEntityId, entityId),
          eq(entityRecords.sourceId, "alice@example.com"),
          isNull(entityRecords.deleted)
        )
      );
    expect(alice?.isValid).toBe(false);
    expect(alice?.validationErrors).toEqual([
      { field: "name", error: "Expected a number" },
    ]);
  });
});
