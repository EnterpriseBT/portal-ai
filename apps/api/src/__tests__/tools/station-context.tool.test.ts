import { jest, describe, it, expect, beforeEach } from "@jest/globals";

// ---------------------------------------------------------------------------
// Mocks — must register before the dynamic import below
// ---------------------------------------------------------------------------

const mockFindStationById = jest.fn<() => Promise<unknown>>();
const mockFindOrgById = jest.fn<() => Promise<unknown>>();
const mockFindColumnDefs = jest.fn<() => Promise<unknown[]>>();
const mockFindStationToolpacks = jest.fn<() => Promise<unknown[]>>();
// #1050: the plan's display name, read off the org's tier row.
// #1232: a view's explicit projection; none (the default) shows every column.
const mockFindViewProjection = jest
  .fn<() => Promise<{ fieldMappingId: string }[]>>()
  .mockResolvedValue([]);
const mockFindTierBySlug = jest
  .fn<() => Promise<unknown>>()
  .mockResolvedValue({ slug: "standard", displayName: "Standard" });

jest.unstable_mockModule("../../services/db.service.js", () => ({
  DbService: {
    repository: {
      stations: { findById: mockFindStationById },
      organizations: { findById: mockFindOrgById },
      columnDefinitions: { findByOrganizationId: mockFindColumnDefs },
      stationToolpacks: { findByStationId: mockFindStationToolpacks },
      tiers: { findBySlug: mockFindTierBySlug },
      curatedViewFieldMappings: {
        findByCuratedViewId: mockFindViewProjection,
      },
    },
  },
}));

// #1050: the station's status, from the shared diagnostics.
const mockForStation = jest.fn<() => Promise<unknown>>();
const mockSituation = jest.fn<() => string>().mockReturnValue("no_records");
jest.unstable_mockModule(
  "../../services/station-diagnostics.service.js",
  () => ({
    StationDiagnosticsService: {
      forStation: mockForStation,
      situation: mockSituation,
    },
  })
);

// #1050: the plan comes from the resolved (cached) tier policy, the same
// one that decides the session's entitlements.
const mockResolveTier = jest
  .fn<() => Promise<unknown>>()
  .mockResolvedValue({ tier: "standard" });
jest.unstable_mockModule("../../services/tier.service.js", () => ({
  TierService: { resolveTier: mockResolveTier },
}));

const mockLoadStation = jest.fn<() => Promise<unknown>>();
jest.unstable_mockModule("../../services/analytics.service.js", () => ({
  AnalyticsService: { loadStation: mockLoadStation },
}));

const mockLoadConnectorInstanceContexts = jest
  .fn<() => Promise<unknown[]>>()
  .mockResolvedValue([]);
jest.unstable_mockModule("../../services/portal.service.js", () => ({
  loadConnectorInstanceContexts: mockLoadConnectorInstanceContexts,
}));
// #648: scopeEntityGroupsToEntities is imported from its own util (not the
// mocked portal.service), so the tool test exercises the REAL scoping.

// Mocked so importing the tool loads no real cache; the tool reads column
// names from the granted views, never from the cache directly.
const mockWideTableStatementCacheGet = jest.fn<
  () => Promise<{
    columns: { columnName: string; normalizedKey: string }[];
  }>
>();
jest.unstable_mockModule(
  "../../services/wide-table-statement.cache.js",
  () => ({
    wideTableStatementCache: { get: mockWideTableStatementCacheGet },
  })
);

const mockResolveEntityCapabilities = jest
  .fn<() => Promise<Record<string, unknown>>>()
  .mockResolvedValue({});
jest.unstable_mockModule("../../utils/resolve-capabilities.util.js", () => ({
  resolveEntityCapabilities: mockResolveEntityCapabilities,
}));

// #599: the tool scopes entities to the caller's granted curated views.
const mockResolveGrantedViewColumns = jest.fn<() => Promise<unknown>>();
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
    resolveGrantedViewColumns: mockResolveGrantedViewColumns,
  },
}));

// #284: the tool reports the station's packs split by what the plan includes,
// so the agent reads the distinction off a field instead of inferring it.
const mockSplitBuiltinPacks =
  jest.fn<
    () => Promise<{ effective: string[]; unentitled: string[]; tier: string }>
  >();
// #306: the tool now reads the station's packs — built-in AND custom —
// through the one resolver. Default delegates to the split mock so the
// pre-existing cases keep describing the same behavior.
const mockResolveStationPacks = jest.fn<
  (
    stationId: string,
    orgId: string
  ) => Promise<{
    effective: string[];
    unentitled: string[];
    customPacks: {
      name: string;
      description: string | null;
      toolNames: string[];
    }[];
    excludedCustomPacks?: string[];
    tier: string;
  }>
>();
jest.unstable_mockModule("../../services/entitlement.service.js", () => ({
  EntitlementService: {
    splitBuiltinPacks: mockSplitBuiltinPacks,
    resolveStationPacks: mockResolveStationPacks,
  },
}));

// ---------------------------------------------------------------------------
// Dynamic import after mocks
// ---------------------------------------------------------------------------

const { StationContextTool } =
  await import("../../tools/station-context.tool.js");

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const STATION_ID = "station-1";
const ORG_ID = "org-1";
const USER_ID = "user-1";

const STATION_DATA = {
  entities: [
    {
      id: "ent-parcels",
      key: "parcels",
      label: "Parcels",
      connectorInstanceId: "ci-1",
      columns: [
        {
          key: "id",
          label: "ID",
          type: "number",
          columnDefinitionId: "cd-id",
          fieldMappingId: "fm-id",
          sourceField: "id",
        },
        {
          key: "address",
          label: "Address",
          type: "text",
          columnDefinitionId: "cd-addr",
          fieldMappingId: "fm-addr",
          sourceField: "address",
        },
        {
          key: "boundary",
          label: "Boundary",
          type: "geometry",
          columnDefinitionId: "cd-geo",
          fieldMappingId: "fm-geo",
          sourceField: "geometry",
        },
      ],
    },
    {
      id: "ent-contacts",
      key: "contacts",
      label: "Contacts",
      connectorInstanceId: "ci-1",
      columns: [],
    },
  ],
  entityGroups: [
    {
      id: "eg-1",
      name: "Customer Orders",
      members: [
        {
          entityKey: "parcels",
          connectorEntityId: "ent-parcels",
          // The link column is one of the member entity's own columns (`id`),
          // as it always is in real data (a group links on a field mapping).
          linkColumnKey: "id",
          linkColumnLabel: "ID",
          linkNormalizedKey: "id",
          isPrimary: true,
        },
      ],
    },
  ],
};

function buildTool() {
  return new StationContextTool().build(STATION_ID, ORG_ID, USER_ID);
}

async function exec(input: Record<string, unknown> = {}) {
  const t = buildTool();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return await (t as any).execute(input, {
    toolCallId: "t",
    messages: [],
    abortSignal: new AbortController().signal,
  });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("StationContextTool", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFindStationById.mockResolvedValue({
      id: STATION_ID,
      name: "Test Station",
    });
    mockFindOrgById.mockResolvedValue({
      id: ORG_ID,
      name: "Acme",
      tier: "standard",
      timezone: "UTC",
    });
    mockFindTierBySlug.mockResolvedValue({
      slug: "standard",
      displayName: "Standard",
    });
    mockForStation.mockResolvedValue({
      available: true,
      hasPacks: true,
      dataSetup: "usable",
      packsEffective: ["data_query"],
      excludedPacks: "gis",
      entityCount: 2,
      hasRecords: false,
      attachmentsMissing: null,
      attachmentsNoAccess: "views",
    });
    mockSituation.mockReturnValue("no_records");
    mockLoadStation.mockResolvedValue(STATION_DATA);
    // #599: each entity is a granted passthrough view with all columns
    // readable — an admin (canPerformAny → true) sees the full catalog.
    mockResolveGrantedViewColumns.mockResolvedValue({
      set: { canPerformAny: () => true, can: () => true },
      views: STATION_DATA.entities.map((e) => ({
        view: {
          id: `view-${e.id}`,
          key: e.key,
          label: e.label,
          connectorEntityId: e.id,
        },
        columns: e.columns.map((c) => ({
          fieldMappingId: c.fieldMappingId,
          columnName: `c_${c.key}`,
          normalizedKey: c.key,
        })),
      })),
    });
    mockLoadConnectorInstanceContexts.mockResolvedValue([
      {
        id: "ci-1",
        name: "NASA NeoWs",
        display: "REST API",
        slug: "rest-api",
      },
    ]);
    mockResolveEntityCapabilities.mockResolvedValue({
      "ent-parcels": { read: true, write: true, push: false },
    });
    // Default: two configured built-ins, both entitled.
    mockFindStationToolpacks.mockResolvedValue([
      { builtinSlug: "data_query", organizationToolpackId: null },
      { builtinSlug: "statistics", organizationToolpackId: null },
    ]);
    mockSplitBuiltinPacks.mockResolvedValue({
      effective: ["data_query", "statistics"],
      unentitled: [],
      tier: "standard",
    });
    // #306: default delegates to the split mock, so cases that drive
    // `mockSplitBuiltinPacks` keep working unchanged.
    mockResolveStationPacks.mockImplementation(async () => ({
      ...(await mockSplitBuiltinPacks()),
      customPacks: [],
      excludedCustomPacks: [],
    }));
    mockFindColumnDefs.mockResolvedValue([
      {
        id: "cd-id",
        key: "id",
        label: "ID",
        type: "number",
        description: "Primary identifier",
      },
      {
        id: "cd-email",
        key: "email",
        label: "Email",
        type: "string",
        description: null,
      },
    ]);
  });

  it("returns the station header plus all sections by default", async () => {
    const result = (await exec()) as {
      station: { id: string; name: string; timezone: string };
      entities: unknown[];
      connectorInstances: unknown[];
      entityGroups: unknown[];
      columnDefinitions: unknown[];
    };

    expect(result.station).toEqual({
      id: STATION_ID,
      name: "Test Station",
      timezone: "UTC",
    });
    expect(result.entities).toHaveLength(2);
    expect(result.connectorInstances).toHaveLength(1);
    expect(result.entityGroups).toHaveLength(1);
    expect(result.columnDefinitions).toHaveLength(2);
  });

  it("scopes entity groups to the caller's granted entities (#648)", async () => {
    // A member granted only `contacts` (ent-contacts) — the "Customer Orders"
    // group's sole member is `parcels` (ent-parcels), which they cannot query,
    // so the group's structure metadata must not appear.
    mockResolveGrantedViewColumns.mockResolvedValueOnce({
      set: { canPerformAny: () => false, can: () => false },
      views: [
        {
          view: {
            id: "view-contacts",
            key: "contacts",
            label: "Contacts",
            connectorEntityId: "ent-contacts",
          },
          columns: [],
        },
      ],
    });

    const result = (await exec({ include: ["entityGroups"] })) as {
      entityGroups: unknown[];
    };

    expect(result.entityGroups).toEqual([]);
  });

  it("drops an entity group whose link column the caller's view projects out (#651)", async () => {
    // A member granted a view over `parcels` (the group's member entity) whose
    // projection excludes the join column `id` — the group, and with it the
    // column's key/label/normalizedKey, must not appear.
    mockResolveGrantedViewColumns.mockResolvedValueOnce({
      set: { canPerformAny: () => false, can: () => false },
      views: [
        {
          view: {
            id: "view-parcels-lite",
            key: "parcels_lite",
            label: "Parcels (lite)",
            connectorEntityId: "ent-parcels",
          },
          columns: [
            {
              fieldMappingId: "fm-addr",
              columnName: "c_address",
              normalizedKey: "address",
            },
          ],
        },
      ],
    });

    const result = (await exec({ include: ["entityGroups"] })) as {
      entityGroups: unknown[];
    };

    expect(result.entityGroups).toEqual([]);
    expect(JSON.stringify(result)).not.toContain('"linkColumnKey"');
  });

  it("returns the org column-definition catalog (#154)", async () => {
    const result = (await exec({ include: ["columnDefinitions"] })) as {
      columnDefinitions: Array<{
        columnDefinitionId: string;
        key: string;
        label: string;
        type: string;
        description: string | null;
      }>;
      entities?: unknown;
      connectorInstances?: unknown;
    };

    expect(mockFindColumnDefs).toHaveBeenCalledWith(ORG_ID);
    // Maps id → columnDefinitionId; carries key/label/type/description.
    expect(result.columnDefinitions).toEqual([
      {
        columnDefinitionId: "cd-id",
        key: "id",
        label: "ID",
        type: "number",
        description: "Primary identifier",
      },
      {
        columnDefinitionId: "cd-email",
        key: "email",
        label: "Email",
        type: "string",
        description: null,
      },
    ]);
    // include-scoping: other sections omitted.
    expect(result.entities).toBeUndefined();
    expect(result.connectorInstances).toBeUndefined();
  });

  it("attaches wideColumnName per column from the granted view's columns", async () => {
    const result = (await exec()) as {
      entities: Array<{
        key: string;
        columns: Array<{
          normalizedKey: string;
          wideColumnName: string | null;
        }>;
      }>;
    };
    const parcels = result.entities.find((e) => e.key === "parcels")!;
    expect(parcels.columns).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          normalizedKey: "id",
          wideColumnName: "c_id",
        }),
        expect.objectContaining({
          normalizedKey: "address",
          wideColumnName: "c_address",
        }),
      ])
    );
  });

  it("surfaces srid: 4326 on geometry columns and null on others (#316)", async () => {
    const result = (await exec()) as {
      entities: Array<{
        key: string;
        columns: Array<{
          normalizedKey: string;
          type: string;
          srid: number | null;
        }>;
      }>;
    };
    const parcels = result.entities.find((e) => e.key === "parcels")!;
    const boundary = parcels.columns.find(
      (c) => c.normalizedKey === "boundary"
    )!;
    expect(boundary.type).toBe("geometry");
    expect(boundary.srid).toBe(4326);
    const address = parcels.columns.find((c) => c.normalizedKey === "address")!;
    expect(address.srid).toBeNull();
  });

  // #1232 smoke walk: a column's `key` is its column definition's key
  // (`enum`), while its SQL column comes from the field mapping's normalized
  // key (`c_category`). Looking the name up by `key` returned null whenever the
  // two differed, and the agent then built `c_enum` itself.
  it("names the SQL column from the field mapping, not the column definition's key", async () => {
    const entity = {
      id: "ent-products",
      key: "products",
      label: "Products",
      connectorInstanceId: "ci-1",
      columns: [
        {
          key: "enum",
          label: "Enum",
          type: "enum",
          columnDefinitionId: "cd-enum",
          fieldMappingId: "fm-category",
          sourceField: "category",
        },
        {
          key: "currency",
          label: "Currency",
          type: "currency",
          columnDefinitionId: "cd-currency",
          fieldMappingId: "fm-price",
          sourceField: "price",
        },
      ],
    };
    mockLoadStation.mockResolvedValue({ entities: [entity], entityGroups: [] });
    mockResolveGrantedViewColumns.mockResolvedValue({
      set: { canPerformAny: () => true, can: () => true },
      views: [
        {
          view: {
            id: "view-products",
            key: "products",
            label: "Products",
            connectorEntityId: entity.id,
          },
          columns: [
            {
              fieldMappingId: "fm-category",
              columnName: "c_category",
              normalizedKey: "category",
            },
            {
              fieldMappingId: "fm-price",
              columnName: "c_price",
              normalizedKey: "price",
            },
          ],
        },
      ],
    });
    const result = (await exec({ include: ["entities"] })) as {
      entities: Array<{
        columns: Array<{ key: string; wideColumnName: string | null }>;
      }>;
    };
    expect(result.entities[0].columns).toEqual([
      expect.objectContaining({
        normalizedKey: "category",
        wideColumnName: "c_category",
      }),
      expect.objectContaining({
        normalizedKey: "price",
        wideColumnName: "c_price",
      }),
    ]);
  });

  // Sweep after the #1232 smoke walk: the column definition's `key` (`enum`)
  // is the name of no input. Record data, view projections and geocode
  // columns all take the field mapping's `normalizedKey`, so that is the key
  // given, and the definition's is not.
  it("gives each column the field mapping's normalizedKey and no definition key", async () => {
    const result = (await exec()) as {
      entities: Array<{ columns: Array<Record<string, unknown>> }>;
    };
    const columns = result.entities.flatMap((e) => e.columns);
    expect(columns.length).toBeGreaterThan(0);
    for (const c of columns) {
      expect(typeof c.normalizedKey).toBe("string");
      expect(c).not.toHaveProperty("key");
    }
  });

  // #1232 review: an entity with mappings whose wide table hasn't been
  // reconciled resolves no view columns. Listing nothing left the agent no
  // key the record tools accept, so a mapped column the view shows is listed
  // by its normalizedKey with a null wideColumnName; one the view's own
  // projection leaves out stays unlisted.
  describe("a mapped column not in the SQL table yet", () => {
    const entity = {
      id: "ent-sites",
      key: "sites",
      label: "Sites",
      connectorInstanceId: "ci-1",
      columns: [
        {
          key: "text",
          normalizedKey: "street_address",
          label: "Street address",
          type: "string",
          columnDefinitionId: "cd-text",
          fieldMappingId: "fm-address",
          sourceField: "address",
        },
        {
          key: "geometry",
          normalizedKey: "location",
          label: "Location",
          type: "geometry",
          columnDefinitionId: "cd-geo",
          fieldMappingId: "fm-location",
          sourceField: "location",
        },
      ],
    };
    const view = {
      id: "view-sites",
      key: "sites",
      label: "Sites",
      connectorEntityId: entity.id,
    };
    type Out = {
      entities: Array<{
        columns: Array<{
          normalizedKey: string;
          wideColumnName: string | null;
        }>;
      }>;
    };

    beforeEach(() => {
      mockLoadStation.mockResolvedValue({
        entities: [entity],
        entityGroups: [],
      });
      mockResolveGrantedViewColumns.mockResolvedValue({
        set: { canPerformAny: () => true, can: () => true },
        views: [
          {
            view,
            columns: [
              {
                fieldMappingId: "fm-address",
                columnName: "c_street_address",
                normalizedKey: "street_address",
              },
            ],
          },
        ],
      });
    });

    it("is listed by its normalizedKey with a null wideColumnName", async () => {
      const result = (await exec({ include: ["entities"] })) as Out;
      expect(result.entities[0].columns).toEqual([
        expect.objectContaining({
          normalizedKey: "street_address",
          wideColumnName: "c_street_address",
        }),
        expect.objectContaining({
          normalizedKey: "location",
          wideColumnName: null,
        }),
      ]);
    });

    it("stays unlisted when the view's projection leaves it out", async () => {
      mockFindViewProjection.mockResolvedValueOnce([
        { fieldMappingId: "fm-address" },
      ]);
      const result = (await exec({ include: ["entities"] })) as Out;
      expect(result.entities[0].columns.map((c) => c.normalizedKey)).toEqual([
        "street_address",
      ]);
    });
  });

  it("names every listed column's SQL column once its table has it", async () => {
    const result = (await exec()) as {
      entities: Array<{ columns: Array<{ wideColumnName: string | null }> }>;
    };
    const columns = result.entities.flatMap((e) => e.columns);
    expect(columns.length).toBeGreaterThan(0);
    expect(columns.every((c) => typeof c.wideColumnName === "string")).toBe(
      true
    );
  });

  // #1232 re-walk: a view keyed `smoke_1232_sites_view` over the entity
  // `smoke_1232_sites`. Asked for the entity's key, station_context returned
  // no entity and said nothing, and the agent told the user a geometry
  // mapping the entity has didn't exist. Either key finds the entity, each
  // entity says both, and a key that finds nothing is named back.
  describe("entityKeys when the view key differs from the entity's", () => {
    const sites = {
      id: "ent-sites",
      key: "smoke_sites",
      label: "Sites",
      connectorInstanceId: "ci-1",
      columns: [
        {
          key: "geometry",
          label: "Geometry",
          type: "geometry",
          columnDefinitionId: "cd-geom",
          fieldMappingId: "fm-geom",
          sourceField: "geometry",
        },
      ],
    };
    beforeEach(() => {
      mockLoadStation.mockResolvedValue({
        entities: [sites],
        entityGroups: [],
      });
      mockResolveGrantedViewColumns.mockResolvedValue({
        set: { canPerformAny: () => true, can: () => true },
        views: [
          {
            view: {
              id: "view-sites",
              key: "smoke_sites_view",
              label: "Sites view",
              connectorEntityId: sites.id,
            },
            columns: [
              {
                fieldMappingId: "fm-geom",
                columnName: "c_geometry",
                normalizedKey: "geometry",
              },
            ],
          },
        ],
      });
    });

    it.each([["smoke_sites_view"], ["smoke_sites"]])(
      "finds the entity by %s, naming both keys",
      async (asked) => {
        const result = (await exec({
          entityKeys: [asked],
          include: ["entities"],
        })) as {
          entities: Array<{ key: string; entityKey: string }>;
          unmatchedEntityKeys?: string[];
        };
        expect(result.entities).toEqual([
          expect.objectContaining({
            key: "smoke_sites_view",
            entityKey: "smoke_sites",
          }),
        ]);
        expect(result.unmatchedEntityKeys).toBeUndefined();
      }
    );

    it("names a key that matched nothing, with the keys that exist", async () => {
      const result = (await exec({
        entityKeys: ["smoke_sites", "nope"],
        include: ["entities"],
      })) as {
        entities: unknown[];
        unmatchedEntityKeys?: string[];
        availableEntityKeys?: string[];
      };
      expect(result.entities).toHaveLength(1);
      expect(result.unmatchedEntityKeys).toEqual(["nope"]);
      expect(result.availableEntityKeys).toEqual([
        "smoke_sites_view",
        "smoke_sites",
      ]);
    });
  });

  it("narrows the entities array when `entityKeys` is supplied", async () => {
    const result = (await exec({ entityKeys: ["parcels"] })) as {
      entities: Array<{ key: string }>;
    };
    expect(result.entities).toHaveLength(1);
    expect(result.entities[0].key).toBe("parcels");
  });

  it("attaches connectorInstanceName per entity from the loaded instances", async () => {
    const result = (await exec({ entityKeys: ["parcels"] })) as {
      entities: Array<{ connectorInstanceName: string | null }>;
    };
    expect(result.entities[0].connectorInstanceName).toBe("NASA NeoWs");
  });

  it("includes capabilities per entity when `capabilities` is in include set", async () => {
    const result = (await exec({
      include: ["entities", "capabilities"],
      entityKeys: ["parcels"],
    })) as {
      entities: Array<{
        capabilities?: { read: boolean; write: boolean; push: boolean };
      }>;
    };
    expect(result.entities[0].capabilities).toEqual({
      read: true,
      write: true,
      push: false,
    });
  });

  it("omits sections that aren't in `include`", async () => {
    const result = (await exec({ include: ["entities"] })) as Record<
      string,
      unknown
    >;
    expect(result.entities).toBeDefined();
    expect(result.connectorInstances).toBeUndefined();
    expect(result.entityGroups).toBeUndefined();
  });

  // ── #599: view-scoping (the OQ2 leak fix) ──────────────────────────

  it("scopes entities + columns to the caller's granted views", async () => {
    // Only `parcels` is granted, and only two of its three columns are
    // readable — `contacts` and the `boundary` column must not leak.
    mockResolveGrantedViewColumns.mockResolvedValueOnce({
      set: { canPerformAny: () => true, can: () => true },
      views: [
        {
          view: {
            id: "v-parcels",
            key: "parcels",
            label: "Parcels",
            connectorEntityId: "ent-parcels",
          },
          columns: [
            {
              fieldMappingId: "fm-id",
              columnName: "c_id",
              normalizedKey: "id",
            },
            {
              fieldMappingId: "fm-addr",
              columnName: "c_address",
              normalizedKey: "address",
            },
          ],
        },
      ],
    });

    const result = (await exec({ include: ["entities"] })) as {
      entities: Array<{
        key: string;
        columns: Array<{ normalizedKey: string }>;
      }>;
    };

    expect(result.entities).toHaveLength(1);
    expect(result.entities[0].key).toBe("parcels");
    expect(result.entities[0].columns.map((c) => c.normalizedKey)).toEqual([
      "id",
      "address",
    ]);
  });

  // #832: a member reads the system-seeded definitions; the catalog lists
  // only what the caller may read, never the whole org's.
  it("lists only the column definitions the caller may read", async () => {
    mockResolveGrantedViewColumns.mockResolvedValueOnce({
      set: {
        canPerformAny: () => true,
        can: (_action: string, o: { id: string }) => o.id === "cd-id",
      },
      views: [],
    });

    const result = (await exec({ include: ["columnDefinitions"] })) as {
      columnDefinitions: Array<{ columnDefinitionId: string }>;
    };

    expect(result.columnDefinitions.map((d) => d.columnDefinitionId)).toEqual([
      "cd-id",
    ]);
  });

  it("omits the columnDefinitions catalog for a non-admin caller", async () => {
    mockResolveGrantedViewColumns.mockResolvedValueOnce({
      set: { canPerformAny: () => false, can: () => false },
      views: [],
    });

    const result = (await exec({ include: ["columnDefinitions"] })) as {
      columnDefinitions?: unknown;
    };

    expect(result.columnDefinitions).toBeUndefined();
  });

  // ── Tool-pack entitlement split (#284) ─────────────────────────────
  //
  // Per CLAUDE.md's tool-surface rule: an LLM can misread guidance, but it
  // can't misread a field it has to echo. The prompt also gates on the
  // effective set, but this is the part the agent can query.

  it("reports the station's packs split into effective and unentitled", async () => {
    mockSplitBuiltinPacks.mockResolvedValueOnce({
      effective: ["data_query"],
      unentitled: ["entity_management"],
      tier: "standard",
    });

    const result = (await exec()) as {
      toolPacks: {
        effective: string[];
        unentitled: string[];
        custom: unknown[];
      };
    };

    expect(result.toolPacks).toEqual({
      effective: ["data_query"],
      unentitled: ["entity_management"],
      // #306 added `custom`; empty here since no custom pack is attached.
      custom: [],
      customNotInPlan: [],
    });
  });

  it("includes the toolPacks section by default", async () => {
    const result = (await exec()) as Record<string, unknown>;
    expect(result.toolPacks).toEqual({
      effective: ["data_query", "statistics"],
      unentitled: [],
      custom: [],
      customNotInPlan: [],
    });
  });

  // #1045: a custom pack the plan excludes is reported by name, apart from
  // the live `custom` packs.
  it("reports custom packs the plan excludes as customNotInPlan", async () => {
    mockResolveStationPacks.mockResolvedValueOnce({
      effective: ["rbac_management"],
      unentitled: [],
      customPacks: [],
      excludedCustomPacks: ["acme"],
      tier: "standard",
    });
    const result = (await exec()) as {
      toolPacks: { custom: unknown[]; customNotInPlan: string[] };
    };
    expect(result.toolPacks.custom).toEqual([]);
    expect(result.toolPacks.customNotInPlan).toEqual(["acme"]);
  });

  // ── Custom packs in the inventory (#306) ───────────────────────────
  //
  // The reported bug: a registered custom pack was attached and callable, but
  // this section reported built-ins only, so the agent told the user the pack
  // did not exist and pointed at Subscription & Billing.

  it("reports attached custom packs and their tool names", async () => {
    mockResolveStationPacks.mockResolvedValueOnce({
      effective: ["data_query"],
      unentitled: [],
      customPacks: [
        {
          name: "smoke",
          description: "Internal CRM helpers.",
          toolNames: ["refresh_crm", "sync_all_records"],
        },
      ],
      tier: "pro",
    });

    const result = (await exec()) as {
      toolPacks: {
        effective: string[];
        unentitled: string[];
        custom: {
          name: string;
          description: string | null;
          toolNames: string[];
        }[];
      };
    };

    expect(result.toolPacks.custom).toEqual([
      {
        name: "smoke",
        description: "Internal CRM helpers.",
        toolNames: ["refresh_crm", "sync_all_records"],
      },
    ]);
    // A custom pack must never be reported as a plan limit.
    expect(result.toolPacks.unentitled).toEqual([]);
  });

  it("reports an empty custom list when the station has none", async () => {
    const result = (await exec()) as {
      toolPacks: { custom: unknown[] };
    };
    expect(result.toolPacks.custom).toEqual([]);
  });

  it("resolves packs by station and org id", async () => {
    await exec();
    expect(mockResolveStationPacks).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String)
    );
  });

  it("omits the toolPacks section when `include` excludes it", async () => {
    const result = (await exec({ include: ["entities"] })) as Record<
      string,
      unknown
    >;
    expect(result.toolPacks).toBeUndefined();
    // …and doesn't pay for the split it isn't reporting.
    expect(mockSplitBuiltinPacks).not.toHaveBeenCalled();
  });

  it("falls back to UTC when the org's timezone is not a valid IANA name", async () => {
    mockFindOrgById.mockResolvedValueOnce({ id: ORG_ID, timezone: "Not/Real" });
    const result = (await exec()) as {
      station: { timezone: string };
    };
    expect(result.station.timezone).toBe("UTC");
  });
});

describe("StationContextTool — organization and status (#1050)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFindStationById.mockResolvedValue({ id: STATION_ID, name: "Test" });
    mockFindOrgById.mockResolvedValue({
      id: ORG_ID,
      name: "Acme",
      tier: "pro",
      timezone: "UTC",
    });
    mockFindTierBySlug.mockResolvedValue({ slug: "pro", displayName: "Pro" });
    mockResolveTier.mockResolvedValue({ tier: "pro" });
    mockForStation.mockResolvedValue({
      available: true,
      hasPacks: true,
      dataSetup: "usable",
      packsEffective: ["data_query", "help"],
      excludedPacks: "gis",
      entityCount: 2,
      hasRecords: false,
      attachmentsMissing: "connectors",
      attachmentsNoAccess: null,
    });
    mockSituation.mockReturnValue("attachments_missing");
    mockLoadStation.mockResolvedValue({ entities: [], entityGroups: [] });
    mockResolveGrantedViewColumns.mockResolvedValue({
      set: { canPerformAny: () => true, can: () => true },
      views: [],
    });
    mockResolveStationPacks.mockResolvedValue({
      effective: [],
      unentitled: [],
      customPacks: [],
      excludedCustomPacks: [],
      tier: "pro",
    });
    mockFindColumnDefs.mockResolvedValue([]);
  });

  it.each([undefined, ["entities"], ["toolPacks"], ["columnDefinitions"]])(
    "always reports the organization and its plan (include=%j)",
    async (include) => {
      const out = await exec(include ? { include } : {});
      expect(out.organization).toEqual({
        name: "Acme",
        plan: { slug: "pro", displayName: "Pro" },
      });
    }
  );

  it.each([undefined, ["entities"]])(
    "always reports the station's status from the shared diagnostics (include=%j)",
    async (include) => {
      const out = await exec(include ? { include } : {});
      expect(out.status).toEqual({
        situation: "attachments_missing",
        packsEffective: ["data_query", "help"],
        attachments: { missing: "connectors", inaccessible: null },
        hasRecords: false,
        planExcludedPacks: "gis",
      });
      expect(mockForStation).toHaveBeenCalledWith(STATION_ID, ORG_ID, USER_ID);
    }
  );

  it("doesn't list stations: the agent doesn't steer users between them", async () => {
    await expect(exec({ include: ["stations"] })).rejects.toThrow();
    const out = await exec({});
    expect(out).not.toHaveProperty("stations");
  });

  it("reports the plan the entitlements resolve to, not the raw slug", async () => {
    // An org on an unknown or blank slug falls back to the default tier for
    // its entitlements; the plan named to the agent must be that one too.
    mockFindOrgById.mockResolvedValue({
      id: ORG_ID,
      name: "Acme",
      tier: "",
      timezone: "UTC",
    });
    mockResolveTier.mockResolvedValue({ tier: "standard" });
    mockFindTierBySlug.mockResolvedValue({
      slug: "standard",
      displayName: "Standard",
    });
    const out = await exec({});
    expect(out.organization.plan).toEqual({
      slug: "standard",
      displayName: "Standard",
    });
    expect(mockFindTierBySlug).toHaveBeenCalledWith("standard");
  });

  it("still answers when the plan's display name can't be read", async () => {
    mockFindTierBySlug.mockRejectedValue(new Error("db blip"));
    const out = await exec({});
    expect(out.organization.plan).toEqual({ slug: "pro", displayName: "pro" });
  });
});
