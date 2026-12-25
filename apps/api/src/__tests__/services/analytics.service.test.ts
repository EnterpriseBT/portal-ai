import {
  jest,
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
} from "@jest/globals";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockFindByStationId = jest.fn<() => Promise<unknown[]>>();
const mockFindByConnectorInstanceId = jest.fn<() => Promise<unknown[]>>();
const mockFindReachByStationId = jest.fn<() => Promise<unknown[]>>();
const mockFindFieldMappingsByEntityIds =
  jest.fn<() => Promise<Map<string, unknown[]>>>();
const mockFindByConnectorEntityId_records = jest.fn<() => Promise<unknown[]>>();
const mockFindByConnectorEntityId_members = jest.fn<() => Promise<unknown[]>>();
const mockFindByEntityGroupId = jest.fn<() => Promise<unknown[]>>();
const mockFindById_group = jest.fn<() => Promise<unknown>>();
const mockFindMany_entities = jest.fn<() => Promise<unknown[]>>();
const mockFindByOrganizationId_colDefs = jest
  .fn<() => Promise<unknown[]>>()
  .mockResolvedValue([]);

// Mock direct db import for _connector_instances metadata query in loadStation
const _mockSelectChain = {
  from: () => _mockSelectChain,
  where: () => Promise.resolve([]),
};
jest.unstable_mockModule("../../db/client.js", () => ({
  db: { select: () => _mockSelectChain },
}));

jest.unstable_mockModule("../../services/db.service.js", () => ({
  DbService: {
    repository: {
      stationInstances: {
        findByStationId: mockFindByStationId,
      },
      stationViews: {
        findReachByStationId: mockFindReachByStationId,
      },
      connectorEntities: {
        findByConnectorInstanceId: mockFindByConnectorInstanceId,
        findFieldMappingsByEntityIds: mockFindFieldMappingsByEntityIds,
        findMany: mockFindMany_entities,
      },
      entityRecords: {
        findByConnectorEntityId: mockFindByConnectorEntityId_records,
        findHydratedMany: mockFindByConnectorEntityId_records,
      },
      entityGroupMembers: {
        findByConnectorEntityId: mockFindByConnectorEntityId_members,
        findByEntityGroupId: mockFindByEntityGroupId,
      },
      entityGroups: {
        findById: mockFindById_group,
      },
      columnDefinitions: {
        findByOrganizationId: mockFindByOrganizationId_colDefs,
      },
    },
  },
}));

const { AnalyticsService } =
  await import("../../services/analytics.service.js");

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const STATION_ID = "station-001";
const ORG_ID = "org-001";

const STATION_INSTANCES = [
  { id: "si-1", stationId: STATION_ID, connectorInstanceId: "ci-1" },
  { id: "si-2", stationId: STATION_ID, connectorInstanceId: "ci-2" },
];

const ENTITIES = [
  {
    id: "ent-1",
    key: "customers",
    label: "Customers",
    connectorInstanceId: "ci-1",
  },
  { id: "ent-2", key: "orders", label: "Orders", connectorInstanceId: "ci-1" },
  {
    id: "ent-3",
    key: "products",
    label: "Products",
    connectorInstanceId: "ci-2",
  },
];

const FIELD_MAPPINGS_MAP = new Map<string, unknown[]>([
  [
    "ent-1",
    [
      {
        id: "fm-1",
        connectorEntityId: "ent-1",
        columnDefinitionId: "cd-1",
        columnDefinition: { key: "name", label: "Name", type: "string" },
      },
      {
        id: "fm-2",
        connectorEntityId: "ent-1",
        columnDefinitionId: "cd-2",
        columnDefinition: { key: "email", label: "Email", type: "string" },
      },
      {
        id: "fm-3",
        connectorEntityId: "ent-1",
        columnDefinitionId: "cd-3",
        columnDefinition: {
          key: "customer_id",
          label: "Customer ID",
          type: "string",
        },
      },
    ],
  ],
  [
    "ent-2",
    [
      {
        id: "fm-4",
        connectorEntityId: "ent-2",
        columnDefinitionId: "cd-4",
        columnDefinition: {
          key: "order_id",
          label: "Order ID",
          type: "string",
        },
      },
      {
        id: "fm-5",
        connectorEntityId: "ent-2",
        columnDefinitionId: "cd-5",
        columnDefinition: { key: "amount", label: "Amount", type: "number" },
      },
      {
        id: "fm-6",
        connectorEntityId: "ent-2",
        columnDefinitionId: "cd-6",
        columnDefinition: {
          key: "customer_id",
          label: "Customer ID",
          type: "string",
        },
      },
    ],
  ],
  [
    "ent-3",
    [
      {
        id: "fm-7",
        connectorEntityId: "ent-3",
        columnDefinitionId: "cd-7",
        columnDefinition: {
          key: "product_name",
          label: "Product Name",
          type: "string",
        },
      },
      {
        id: "fm-8",
        connectorEntityId: "ent-3",
        columnDefinitionId: "cd-8",
        columnDefinition: { key: "price", label: "Price", type: "number" },
      },
    ],
  ],
]);

const CUSTOMER_RECORDS = [
  {
    id: "r1",
    normalizedData: {
      name: "Alice",
      email: "alice@example.com",
      customer_id: "C001",
    },
  },
  {
    id: "r2",
    normalizedData: {
      name: "Bob",
      email: "bob@example.com",
      customer_id: "C002",
    },
  },
  {
    id: "r3",
    normalizedData: {
      name: "Charlie",
      email: "charlie@example.com",
      customer_id: "C003",
    },
  },
];

const ORDER_RECORDS = [
  {
    id: "r4",
    normalizedData: { order_id: "O001", amount: 100, customer_id: "C001" },
  },
  {
    id: "r5",
    normalizedData: { order_id: "O002", amount: 250, customer_id: "C002" },
  },
  {
    id: "r6",
    normalizedData: { order_id: "O003", amount: 75, customer_id: "C001" },
  },
  {
    id: "r7",
    normalizedData: { order_id: "O004", amount: 300, customer_id: "C003" },
  },
];

const PRODUCT_RECORDS = [
  { id: "r8", normalizedData: { product_name: "Widget", price: 19.99 } },
  { id: "r9", normalizedData: { product_name: "Gadget", price: 49.99 } },
];

/** Numeric fixture records for statistics/regression/financial tests. */
const NUMERIC_RECORDS = [
  { x: 1, y: 2.1, val: 100, date: "2024-01-01" },
  { x: 2, y: 3.9, val: 105, date: "2024-01-02" },
  { x: 3, y: 6.2, val: 102, date: "2024-01-03" },
  { x: 4, y: 7.8, val: 110, date: "2024-01-04" },
  { x: 5, y: 10.1, val: 108, date: "2024-01-05" },
  { x: 6, y: 12.0, val: 115, date: "2024-01-06" },
  { x: 7, y: 13.9, val: 120, date: "2024-01-07" },
  { x: 8, y: 16.1, val: 118, date: "2024-01-08" },
  { x: 9, y: 17.8, val: 125, date: "2024-01-09" },
  { x: 10, y: 20.2, val: 130, date: "2024-01-10" },
  { x: 11, y: 22.0, val: 128, date: "2024-01-11" },
  { x: 12, y: 23.9, val: 135, date: "2024-01-12" },
  { x: 13, y: 26.1, val: 140, date: "2024-01-13" },
  { x: 14, y: 27.8, val: 138, date: "2024-01-14" },
  { x: 15, y: 30.2, val: 145, date: "2024-01-15" },
];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function setupLoadStationMocks(): void {
  mockFindByStationId.mockResolvedValue(STATION_INSTANCES);
  mockFindByConnectorInstanceId
    .mockResolvedValueOnce([ENTITIES[0], ENTITIES[1]])
    .mockResolvedValueOnce([ENTITIES[2]]);
  mockFindFieldMappingsByEntityIds.mockResolvedValue(FIELD_MAPPINGS_MAP);
  mockFindByConnectorEntityId_records
    .mockResolvedValueOnce(CUSTOMER_RECORDS)
    .mockResolvedValueOnce(ORDER_RECORDS)
    .mockResolvedValueOnce(PRODUCT_RECORDS);
  // No entity groups by default
  mockFindByConnectorEntityId_members.mockResolvedValue([]);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("AnalyticsService", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // No curated views attached unless a test says so.
    mockFindReachByStationId.mockResolvedValue([]);
  });

  afterEach(() => {
    // Phase 3 slice 5: `AnalyticsService.cleanup` no longer exists — the
    // station's in-memory AlaSQL state went with the slice. Nothing to
    // clean up here.
  });

  // -----------------------------------------------------------------------
  // loadStation
  // -----------------------------------------------------------------------

  describe("loadStation()", () => {
    it("returns entity metadata and entity groups (no records map after slice 5)", async () => {
      setupLoadStationMocks();

      const result = await AnalyticsService.loadStation(STATION_ID, ORG_ID);

      expect(result.entities).toHaveLength(3);
      expect(result.entities.map((e) => e.key)).toEqual([
        "customers",
        "orders",
        "products",
      ]);

      // Columns built from field mappings
      const customersEntity = result.entities.find(
        (e) => e.key === "customers"
      )!;
      expect(customersEntity.columns).toHaveLength(3);
      expect(customersEntity.columns.map((c) => c.key)).toContain("name");
      expect(customersEntity.columns.map((c) => c.key)).toContain("email");

      // The records map is gone — loadStation is metadata-only after
      // Phase 3 slice 5.
      expect("records" in result).toBe(false);
    });

    it("returns empty entities/entityGroups when station has no connector instances", async () => {
      mockFindByStationId.mockResolvedValue([]);

      const result = await AnalyticsService.loadStation(STATION_ID, ORG_ID);

      expect(result.entities).toHaveLength(0);
      expect(result.entityGroups).toHaveLength(0);
    });

    describe("entities behind attached views (#1436)", () => {
      const LEDGER = {
        id: "ent-ledger",
        key: "ledger",
        label: "Ledger",
        connectorInstanceId: "ci-ledger",
        organizationId: ORG_ID,
      };
      const LEDGER_MAPPINGS = new Map<string, unknown[]>([
        [
          "ent-ledger",
          [
            {
              id: "fm-amount",
              connectorEntityId: "ent-ledger",
              columnDefinitionId: "cd-amount",
              normalizedKey: "amount",
              columnDefinition: {
                key: "amount",
                label: "Amount",
                type: "number",
              },
            },
          ],
        ],
      ]);

      it("loads a view's entity with its columns when its connector isn't attached", async () => {
        mockFindByStationId.mockResolvedValue([]);
        mockFindReachByStationId.mockResolvedValue([
          { connectorEntityId: "ent-ledger", connectorInstanceId: "ci-ledger" },
        ]);
        mockFindMany_entities.mockResolvedValue([LEDGER]);
        mockFindFieldMappingsByEntityIds.mockResolvedValue(LEDGER_MAPPINGS);
        mockFindByConnectorEntityId_members.mockResolvedValue([]);

        const result = await AnalyticsService.loadStation(STATION_ID, ORG_ID);

        expect(result.entities).toHaveLength(1);
        expect(result.entities[0]).toMatchObject({
          id: "ent-ledger",
          key: "ledger",
          connectorInstanceId: "ci-ledger",
        });
        expect(result.entities[0].columns.map((c) => c.key)).toEqual([
          "amount",
        ]);
        // Read in the station's org only.
        expect(mockFindMany_entities).toHaveBeenCalledWith(expect.anything(), {
          organizationId: ORG_ID,
        });
      });

      it("lists an entity reached through both its connector and a view once", async () => {
        setupLoadStationMocks();
        mockFindReachByStationId.mockResolvedValue([
          { connectorEntityId: "ent-1", connectorInstanceId: "ci-1" },
        ]);

        const result = await AnalyticsService.loadStation(STATION_ID, ORG_ID);

        expect(result.entities.map((e) => e.id)).toEqual([
          "ent-1",
          "ent-2",
          "ent-3",
        ]);
        expect(mockFindMany_entities).not.toHaveBeenCalled();
      });

      it("adds a view-only entity to the attached connectors' entities", async () => {
        setupLoadStationMocks();
        mockFindReachByStationId.mockResolvedValue([
          { connectorEntityId: "ent-ledger", connectorInstanceId: "ci-ledger" },
        ]);
        mockFindMany_entities.mockResolvedValue([LEDGER]);

        const result = await AnalyticsService.loadStation(STATION_ID, ORG_ID);

        expect(result.entities.map((e) => e.key)).toEqual([
          "customers",
          "orders",
          "products",
          "ledger",
        ]);
      });

      it("loads nothing for a view whose entity the org query doesn't return", async () => {
        mockFindByStationId.mockResolvedValue([]);
        mockFindReachByStationId.mockResolvedValue([
          { connectorEntityId: "ent-other-org", connectorInstanceId: "ci-x" },
        ]);
        mockFindMany_entities.mockResolvedValue([]);
        mockFindFieldMappingsByEntityIds.mockResolvedValue(new Map());
        mockFindByConnectorEntityId_members.mockResolvedValue([]);

        const result = await AnalyticsService.loadStation(STATION_ID, ORG_ID);

        expect(result.entities).toHaveLength(0);
      });
    });

    it("should return empty when station has no entities", async () => {
      mockFindByStationId.mockResolvedValue(STATION_INSTANCES);
      mockFindByConnectorInstanceId.mockResolvedValue([]);

      const result = await AnalyticsService.loadStation(STATION_ID, ORG_ID);

      expect(result.entities).toHaveLength(0);
    });

    it("should return entityGroups with correct members and link columns when Entity Groups exist", async () => {
      setupLoadStationMocks();

      // Set up entity group mocks — group links customers and orders by customer_id
      const groupId = "eg-1";
      mockFindByConnectorEntityId_members
        .mockReset()
        .mockResolvedValueOnce([
          { id: "egm-1", entityGroupId: groupId, connectorEntityId: "ent-1" },
        ])
        .mockResolvedValueOnce([
          { id: "egm-2", entityGroupId: groupId, connectorEntityId: "ent-2" },
        ])
        .mockResolvedValueOnce([]); // products has no group memberships

      mockFindById_group.mockResolvedValue({
        id: groupId,
        name: "Customer Identity",
        organizationId: ORG_ID,
      });

      mockFindByEntityGroupId.mockResolvedValue([
        {
          id: "egm-1",
          entityGroupId: groupId,
          connectorEntityId: "ent-1",
          linkFieldMappingId: "fm-3",
          isPrimary: true,
          connectorEntity: ENTITIES[0],
          fieldMapping: { id: "fm-3", columnDefinitionId: "cd-3" },
          columnDefinition: { key: "customer_id", label: "Customer ID" },
        },
        {
          id: "egm-2",
          entityGroupId: groupId,
          connectorEntityId: "ent-2",
          linkFieldMappingId: "fm-6",
          isPrimary: false,
          connectorEntity: ENTITIES[1],
          fieldMapping: { id: "fm-6", columnDefinitionId: "cd-6" },
          columnDefinition: { key: "customer_id", label: "Customer ID" },
        },
      ]);

      const result = await AnalyticsService.loadStation(STATION_ID, ORG_ID);

      expect(result.entityGroups).toHaveLength(1);
      const group = result.entityGroups[0];
      expect(group.name).toBe("Customer Identity");
      expect(group.members).toHaveLength(2);

      const primaryMember = group.members.find((m) => m.isPrimary)!;
      expect(primaryMember.entityKey).toBe("customers");
      expect(primaryMember.linkColumnKey).toBe("customer_id");

      const secondaryMember = group.members.find((m) => !m.isPrimary)!;
      expect(secondaryMember.entityKey).toBe("orders");
      expect(secondaryMember.linkColumnKey).toBe("customer_id");
    });

    it("should return empty entityGroups when no groups have ≥2 loaded members", async () => {
      setupLoadStationMocks();

      // Only one entity is a member of a group
      const groupId = "eg-1";
      mockFindByConnectorEntityId_members
        .mockReset()
        .mockResolvedValueOnce([
          { id: "egm-1", entityGroupId: groupId, connectorEntityId: "ent-1" },
        ])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]);

      mockFindById_group.mockResolvedValue({
        id: groupId,
        name: "Lonely Group",
        organizationId: ORG_ID,
      });

      mockFindByEntityGroupId.mockResolvedValue([
        {
          id: "egm-1",
          entityGroupId: groupId,
          connectorEntityId: "ent-1",
          linkFieldMappingId: "fm-3",
          isPrimary: true,
          connectorEntity: ENTITIES[0],
          fieldMapping: { id: "fm-3", columnDefinitionId: "cd-3" },
          columnDefinition: { key: "customer_id", label: "Customer ID" },
        },
      ]);

      const result = await AnalyticsService.loadStation(STATION_ID, ORG_ID);
      expect(result.entityGroups).toHaveLength(0);
    });
  });

  // -----------------------------------------------------------------------
  // sqlQuery
  // -----------------------------------------------------------------------

  // Phase 3 slice 2: sqlQuery moved off AlaSQL onto Postgres-direct and
  // these AlaSQL-shaped expectations (`[customers]`, "Blocked SQL operation",
  // "Station not loaded") no longer match. Slice 5 deletes the AlaSQL surface
  // entirely and replaces these tests with new envelope-shape assertions
  // alongside the new Postgres-direct integration suite at
  // `apps/api/src/__tests__/__integration__/services/portal-sql.service.integration.test.ts`.
  describe.skip("sqlQuery() — AlaSQL-coupled, retired in slice 2", () => {
    it("placeholder — see portal-sql.service.integration.test.ts", () => {
      expect(true).toBe(true);
    });
  });

  // The chart-spec compute + validators were removed in #272.

  // -----------------------------------------------------------------------
  // resolveIdentity
  // -----------------------------------------------------------------------

  // Phase 3 slice 3: resolveIdentity now reads from the phase-2 wide
  // tables (via `wideTableRepo.fetchProjectedRows`) instead of the AlaSQL
  // preload. The old unit tests below seeded AlaSQL via `loadStation` —
  // they no longer drive the new code path. Integration-level coverage
  // for the Postgres-direct surface lives in
  // `apps/api/src/__tests__/__integration__/services/analytics-resolve-identity.integration.test.ts`.
  describe.skip("resolveIdentity() — AlaSQL-coupled, retired in slice 3", () => {
    it("placeholder", () => {
      expect(true).toBe(true);
    });
  });

  // -----------------------------------------------------------------------
  // cluster
  // -----------------------------------------------------------------------

  describe("cluster()", () => {
    it("should return k-means clusters and centroids", () => {
      const records = [
        { a: 1, b: 1 },
        { a: 1.5, b: 2 },
        { a: 2, b: 1 },
        { a: 10, b: 10 },
        { a: 11, b: 10 },
        { a: 10, b: 11 },
      ];

      const result = AnalyticsService.cluster({
        records,
        columns: ["a", "b"],
        k: 2,
      });

      expect(result.clusters).toHaveLength(6);
      expect(result.centroids).toHaveLength(2);

      // Records in the same cluster should be near each other
      const cluster0 = result.clusters[0];
      expect(result.clusters[1]).toBe(cluster0);
      expect(result.clusters[2]).toBe(cluster0);
    });

    it("should return empty for empty records", () => {
      const result = AnalyticsService.cluster({
        records: [],
        columns: ["a"],
        k: 2,
      });

      expect(result.clusters).toHaveLength(0);
      expect(result.centroids).toHaveLength(0);
    });

    it("should throw for non-numeric values", () => {
      expect(() =>
        AnalyticsService.cluster({
          records: [{ a: "text", b: 1 }],
          columns: ["a", "b"],
          k: 2,
        })
      ).toThrow('Non-numeric value in column "a"');
    });

    it("seed makes clustering deterministic across runs", () => {
      const records = [
        { a: 1, b: 1 },
        { a: 1.5, b: 2 },
        { a: 2, b: 1 },
        { a: 10, b: 10 },
        { a: 11, b: 10 },
        { a: 10, b: 11 },
      ];
      const r1 = AnalyticsService.cluster({
        records,
        columns: ["a", "b"],
        k: 2,
        seed: 42,
      });
      const r2 = AnalyticsService.cluster({
        records,
        columns: ["a", "b"],
        k: 2,
        seed: 42,
      });
      expect(r2.clusters).toEqual(r1.clusters);
      expect(r2.centroids).toEqual(r1.centroids);
    });

    it("standardize: true produces partition-equivalent assignments to a manually-standardized fit", () => {
      const records = [
        { a: 0.1, b: 100 },
        { a: 0.2, b: 200 },
        { a: 0.15, b: 150 },
        { a: 0.8, b: 800 },
        { a: 0.9, b: 900 },
        { a: 0.85, b: 850 },
      ];
      const cols = ["a", "b"] as const;
      const aVals = records.map((r) => r.a);
      const bVals = records.map((r) => r.b);
      const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
      const stddev = (xs: number[]) => {
        const m = mean(xs);
        return Math.sqrt(
          xs.reduce((acc, v) => acc + (v - m) ** 2, 0) / (xs.length - 1)
        );
      };
      const meanA = mean(aVals);
      const meanB = mean(bVals);
      const sdA = stddev(aVals);
      const sdB = stddev(bVals);
      const standardized = records.map((r) => ({
        a: (r.a - meanA) / sdA,
        b: (r.b - meanB) / sdB,
      }));

      const built = AnalyticsService.cluster({
        records,
        columns: [...cols],
        k: 2,
        standardize: true,
        seed: 7,
      });
      const manual = AnalyticsService.cluster({
        records: standardized,
        columns: [...cols],
        k: 2,
        seed: 7,
      });

      // Cluster *labels* are not stable, but the partition is. Compare by
      // mapping each cluster id to the canonical id of its first member.
      const canonical = (clusters: number[]): number[] => {
        const map = new Map<number, number>();
        let next = 0;
        return clusters.map((c) => {
          if (!map.has(c)) map.set(c, next++);
          return map.get(c)!;
        });
      };
      expect(canonical(built.clusters)).toEqual(canonical(manual.clusters));
    });

    it("standardize: true returns centroids in original-data units", () => {
      const records = [
        { a: 0.1, b: 100 },
        { a: 0.2, b: 200 },
        { a: 0.15, b: 150 },
        { a: 0.8, b: 800 },
        { a: 0.9, b: 900 },
        { a: 0.85, b: 850 },
      ];
      const result = AnalyticsService.cluster({
        records,
        columns: ["a", "b"],
        k: 2,
        standardize: true,
        seed: 7,
      });
      // Each centroid's `b` component should land in the original [100, 900]
      // range, not in the [-2, 2] standardized range.
      for (const centroid of result.centroids) {
        expect(centroid[1]).toBeGreaterThan(50);
        expect(centroid[1]).toBeLessThan(1000);
      }
    });

    it("standardize: true survives a zero-stddev column", () => {
      const records = [
        { a: 1, c: 7 },
        { a: 2, c: 7 },
        { a: 3, c: 7 },
        { a: 10, c: 7 },
        { a: 11, c: 7 },
        { a: 12, c: 7 },
      ];
      const result = AnalyticsService.cluster({
        records,
        columns: ["a", "c"],
        k: 2,
        standardize: true,
        seed: 7,
      });
      // The constant column rounds back to the original mean (7) on un-standardize.
      for (const centroid of result.centroids) {
        expect(centroid[1]).toBeCloseTo(7, 9);
      }
    });

    it("maxIterations: 1 still returns valid result shape", () => {
      const records = [
        { a: 1, b: 1 },
        { a: 1.5, b: 2 },
        { a: 2, b: 1 },
        { a: 10, b: 10 },
        { a: 11, b: 10 },
        { a: 10, b: 11 },
      ];
      const result = AnalyticsService.cluster({
        records,
        columns: ["a", "b"],
        k: 2,
        maxIterations: 1,
      });
      expect(result.clusters).toHaveLength(6);
      expect(result.centroids).toHaveLength(2);
    });
  });

  // -----------------------------------------------------------------------
  // regression
  // -----------------------------------------------------------------------

  describe("regression()", () => {
    it("should compute linear regression with high R² for linear data", () => {
      const result = AnalyticsService.regression({
        records: NUMERIC_RECORDS,
        x: "x",
        y: "y",
        type: "linear",
      });

      // y ≈ 2x, so slope ≈ 2
      expect(result.coefficients).toHaveLength(2); // [intercept, slope]
      expect(result.coefficients[1]).toBeCloseTo(2.0, 0);
      expect(result.rSquared).toBeGreaterThan(0.99);
      // #155: rising slope's direction reads "increasing", parallel to coefficients
      expect(result.direction).toHaveLength(result.coefficients.length);
      expect(result.direction[1]).toBe("increasing");
    });

    it("labels a declining series 'decreasing' in direction (#155)", () => {
      // y = -3x + 10 — the exact failure mode: a declining trend the agent
      // narrated as "growing". `direction` must report the sign, not a guess.
      const records = Array.from({ length: 10 }, (_, i) => ({
        x: i,
        y: -3 * i + 10,
      }));

      const result = AnalyticsService.regression({
        records,
        x: "x",
        y: "y",
        type: "linear",
      });

      expect(result.coefficients[1]).toBeLessThan(0);
      expect(result.direction[1]).toBe("decreasing");
    });

    it("should compute polynomial regression", () => {
      // Create quadratic data: y = x² + noise
      const records = Array.from({ length: 20 }, (_, i) => ({
        x: i,
        y: i * i + (Math.random() - 0.5) * 2,
      }));

      const result = AnalyticsService.regression({
        records,
        x: "x",
        y: "y",
        type: "polynomial",
        degree: 2,
      });

      expect(result.coefficients).toHaveLength(3); // [a0, a1, a2]
      expect(result.rSquared).toBeGreaterThan(0.95);
      // a2 should be close to 1 (coefficient of x²)
      expect(result.coefficients[2]).toBeCloseTo(1, 0);
    });

    it("should throw for insufficient data", () => {
      expect(() =>
        AnalyticsService.regression({
          records: [{ x: 1, y: 2 }],
          x: "x",
          y: "y",
          type: "linear",
        })
      ).toThrow("at least 2 values");
    });

    it("linear-single returns the five new diagnostic fields", () => {
      const result = AnalyticsService.regression({
        records: NUMERIC_RECORDS,
        x: "x",
        y: "y",
        type: "linear",
      });

      expect(result.residuals).toHaveLength(NUMERIC_RECORDS.length);
      expect(result.standardErrors).toHaveLength(2);
      expect(result.tStatistics).toHaveLength(2);
      expect(result.pValues).toHaveLength(2);
      expect(result.confidenceIntervals.lower).toHaveLength(2);
      expect(result.confidenceIntervals.upper).toHaveLength(2);
      for (let i = 0; i < 2; i++) {
        expect(result.confidenceIntervals.lower[i]).toBeLessThanOrEqual(
          result.coefficients[i]
        );
        expect(result.coefficients[i]).toBeLessThanOrEqual(
          result.confidenceIntervals.upper[i]
        );
      }
    });

    it("linear-single produces non-trivial SEs and clear-signal t-stats", () => {
      // x=[1..10], slightly noisy y. Computed expected values from the
      // closed-form OLS formula on this fixture (verified by hand):
      //   slope ≈ 0.9776, intercept ≈ 1.2533, stderr_slope ≈ 0.0156,
      //   t_slope ≈ 62.7 (huge — strong linear signal).
      const records = [
        { x: 1, y: 2.5 },
        { x: 2, y: 3.1 },
        { x: 3, y: 4.0 },
        { x: 4, y: 5.2 },
        { x: 5, y: 6.1 },
        { x: 6, y: 7.0 },
        { x: 7, y: 8.1 },
        { x: 8, y: 9.2 },
        { x: 9, y: 10.0 },
        { x: 10, y: 11.1 },
      ];
      const result = AnalyticsService.regression({
        records,
        x: "x",
        y: "y",
        type: "linear",
      });
      expect(result.coefficients[0]).toBeCloseTo(1.2533, 3);
      expect(result.coefficients[1]).toBeCloseTo(0.9776, 3);
      expect(result.standardErrors[1]).toBeGreaterThan(0);
      expect(result.standardErrors[1]).toBeLessThan(0.05);
      // Clear linear signal — slope t-stat should dominate
      expect(Math.abs(result.tStatistics[1])).toBeGreaterThan(50);
      expect(result.pValues[1]).toBeLessThan(1e-9);
    });

    it("multivariate fit on xColumns: [a, b] returns 3 coefficients with high R²", () => {
      // y = 2 + 3a + 4b + small noise
      const records = Array.from({ length: 20 }, (_, i) => {
        const a = i % 5;
        const b = Math.floor(i / 5);
        const noise = ((i % 3) - 1) * 0.05;
        return { a, b, y: 2 + 3 * a + 4 * b + noise };
      });
      const result = AnalyticsService.regression({
        records,
        xColumns: ["a", "b"],
        y: "y",
        type: "linear",
      });
      expect(result.coefficients).toHaveLength(3);
      expect(result.coefficients[0]).toBeCloseTo(2, 1);
      expect(result.coefficients[1]).toBeCloseTo(3, 1);
      expect(result.coefficients[2]).toBeCloseTo(4, 1);
      expect(result.rSquared).toBeGreaterThan(0.99);
    });

    it("multivariate residuals sum to ≈ 0 (mean-zero by construction)", () => {
      const records = Array.from({ length: 20 }, (_, i) => {
        const a = i % 5;
        const b = Math.floor(i / 5);
        const noise = ((i % 3) - 1) * 0.05;
        return { a, b, y: 2 + 3 * a + 4 * b + noise };
      });
      const result = AnalyticsService.regression({
        records,
        xColumns: ["a", "b"],
        y: "y",
        type: "linear",
      });
      // In-memory path always returns residuals (optional only because the
      // engine-pushdown path omits them, #130 E2c).
      expect(result.residuals).toBeDefined();
      const sumResiduals = result.residuals!.reduce((s, r) => s + r, 0);
      expect(Math.abs(sumResiduals)).toBeLessThan(1e-9);
    });

    it("multivariate p-values for real-signal slopes are tiny", () => {
      const records = Array.from({ length: 20 }, (_, i) => {
        const a = i % 5;
        const b = Math.floor(i / 5);
        const noise = ((i % 3) - 1) * 0.05;
        return { a, b, y: 2 + 3 * a + 4 * b + noise };
      });
      const result = AnalyticsService.regression({
        records,
        xColumns: ["a", "b"],
        y: "y",
        type: "linear",
      });
      expect(result.pValues[1]).toBeLessThan(0.001);
      expect(result.pValues[2]).toBeLessThan(0.001);
    });

    it("multivariate CIs span coefficients and respect the confidence level", () => {
      const records = Array.from({ length: 20 }, (_, i) => {
        const a = i % 5;
        const b = Math.floor(i / 5);
        const noise = ((i % 3) - 1) * 0.05;
        return { a, b, y: 2 + 3 * a + 4 * b + noise };
      });
      const ci95 = AnalyticsService.regression({
        records,
        xColumns: ["a", "b"],
        y: "y",
        type: "linear",
      });
      const ci99 = AnalyticsService.regression({
        records,
        xColumns: ["a", "b"],
        y: "y",
        type: "linear",
        confidence: 0.99,
      });

      // 0.99 CI must be wider than 0.95 CI for at least one slope coefficient.
      const width95 =
        ci95.confidenceIntervals.upper[1] - ci95.confidenceIntervals.lower[1];
      const width99 =
        ci99.confidenceIntervals.upper[1] - ci99.confidenceIntervals.lower[1];
      expect(width99).toBeGreaterThan(width95);

      // CIs span the point estimate
      for (let i = 0; i < 3; i++) {
        expect(ci95.confidenceIntervals.lower[i]).toBeLessThanOrEqual(
          ci95.coefficients[i]
        );
        expect(ci95.coefficients[i]).toBeLessThanOrEqual(
          ci95.confidenceIntervals.upper[i]
        );
      }
    });

    it("xColumns and x together is rejected", () => {
      expect(() =>
        AnalyticsService.regression({
          records: NUMERIC_RECORDS,
          x: "x",
          xColumns: ["x"],
          y: "y",
          type: "linear",
        })
      ).toThrow(/specify either x or xColumns, not both/);
    });

    it("xColumns with type 'polynomial' is rejected", () => {
      expect(() =>
        AnalyticsService.regression({
          records: NUMERIC_RECORDS,
          xColumns: ["x"],
          y: "y",
          type: "polynomial",
        })
      ).toThrow(/multivariate polynomial regression is not supported/);
    });

    it("polynomial degree 2 result includes the five diagnostic fields", () => {
      const records = Array.from({ length: 20 }, (_, i) => ({
        x: i,
        y: i * i + ((i % 3) - 1) * 0.1,
      }));
      const result = AnalyticsService.regression({
        records,
        x: "x",
        y: "y",
        type: "polynomial",
        degree: 2,
      });
      expect(result.coefficients).toHaveLength(3);
      expect(result.residuals).toHaveLength(20);
      expect(result.standardErrors).toHaveLength(3);
      expect(result.tStatistics).toHaveLength(3);
      expect(result.pValues).toHaveLength(3);
      expect(result.confidenceIntervals.lower).toHaveLength(3);
    });

    it("computes high-R² fit for cubic data with degree 3", () => {
      // y = x³ + small noise on x ∈ [-10, 10]
      const records = Array.from({ length: 21 }, (_, i) => {
        const x = i - 10;
        return { x, y: x ** 3 + (Math.random() - 0.5) * 2 };
      });

      const result = AnalyticsService.regression({
        records,
        x: "x",
        y: "y",
        type: "polynomial",
        degree: 3,
      });

      expect(result.coefficients).toHaveLength(4); // [a0, a1, a2, a3]
      expect(result.rSquared).toBeGreaterThan(0.99);
      // a3 should be close to 1 (coefficient of x³)
      expect(result.coefficients[3]).toBeCloseTo(1, 1);
    });
  });

  // -----------------------------------------------------------------------
  // logisticRegression
  // -----------------------------------------------------------------------

  describe("logisticRegression()", () => {
    const SEPARABLE_RECORDS = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 2, y: 0 },
      { x: 3, y: 0 },
      { x: 4, y: 0 },
      { x: 5, y: 1 },
      { x: 6, y: 1 },
      { x: 7, y: 1 },
      { x: 8, y: 1 },
      { x: 9, y: 1 },
    ];

    it("reaches 100% accuracy on a well-separated single feature", () => {
      // On perfectly-separable data IRLS coefficients grow without bound,
      // so the relative-delta convergence check may not trigger and the
      // call hits maxIterations. Probabilities saturate correctly to 0/1
      // and accuracy is 100%. The model can read iterations === maxIterations
      // as a saturation signal.
      const result = AnalyticsService.logisticRegression({
        records: SEPARABLE_RECORDS,
        x: "x",
        y: "y",
      });
      expect(result.accuracy).toBe(1);
      for (let i = 0; i < SEPARABLE_RECORDS.length; i++) {
        const yi = SEPARABLE_RECORDS[i].y;
        if (yi === 0) {
          expect(result.probabilities[i]).toBeLessThan(0.5);
        } else {
          expect(result.probabilities[i]).toBeGreaterThanOrEqual(0.5);
        }
      }
    });

    it("multivariate logistic on a 2-feature linear separator", () => {
      const records = Array.from({ length: 20 }, (_, i) => {
        const a = i % 5;
        const b = Math.floor(i / 5);
        return { a, b, y: a + b > 5 ? 1 : 0 };
      });
      const result = AnalyticsService.logisticRegression({
        records,
        xColumns: ["a", "b"],
        y: "y",
      });
      expect(result.coefficients).toHaveLength(3);
      expect(result.accuracy).toBeGreaterThanOrEqual(0.95);
      expect(result.logLoss).toBeLessThan(0.5);
    });

    it("coefficient sign matches the feature direction", () => {
      const result = AnalyticsService.logisticRegression({
        records: SEPARABLE_RECORDS,
        x: "x",
        y: "y",
      });
      // Slope on x: y increases with x → positive slope
      expect(result.coefficients[1]).toBeGreaterThan(0);
    });

    it("log-loss matches a manual recomputation from probabilities", () => {
      const result = AnalyticsService.logisticRegression({
        records: SEPARABLE_RECORDS,
        x: "x",
        y: "y",
      });
      const n = SEPARABLE_RECORDS.length;
      let manual = 0;
      for (let i = 0; i < n; i++) {
        const yi = SEPARABLE_RECORDS[i].y;
        const p = Math.max(1e-15, Math.min(1 - 1e-15, result.probabilities[i]));
        manual += yi * Math.log(p) + (1 - yi) * Math.log(1 - p);
      }
      manual = -manual / n;
      expect(result.logLoss).toBeCloseTo(manual, 9);
    });

    it("all-positive y is rejected", () => {
      expect(() =>
        AnalyticsService.logisticRegression({
          records: [
            { x: 1, y: 1 },
            { x: 2, y: 1 },
            { x: 3, y: 1 },
            { x: 4, y: 1 },
            { x: 5, y: 1 },
          ],
          x: "x",
          y: "y",
        })
      ).toThrow(/at least one of each class/);
    });

    it("all-negative y is rejected", () => {
      expect(() =>
        AnalyticsService.logisticRegression({
          records: [
            { x: 1, y: 0 },
            { x: 2, y: 0 },
            { x: 3, y: 0 },
            { x: 4, y: 0 },
            { x: 5, y: 0 },
          ],
          x: "x",
          y: "y",
        })
      ).toThrow(/at least one of each class/);
    });

    it("out-of-range y values are rejected", () => {
      expect(() =>
        AnalyticsService.logisticRegression({
          records: [
            { x: 1, y: 0 },
            { x: 2, y: 1 },
            { x: 3, y: 2 },
          ],
          x: "x",
          y: "y",
        })
      ).toThrow(/y values must be 0 or 1/);
    });

    it("boolean y values are coerced", () => {
      const records = [
        { x: 0, y: false },
        { x: 1, y: false },
        { x: 2, y: false },
        { x: 3, y: false },
        { x: 4, y: true },
        { x: 5, y: true },
        { x: 6, y: true },
        { x: 7, y: true },
      ];
      const result = AnalyticsService.logisticRegression({
        records,
        x: "x",
        y: "y",
      });
      expect(result.accuracy).toBeGreaterThanOrEqual(0.5);
    });

    it("maxIterations cap is honored", () => {
      const result = AnalyticsService.logisticRegression({
        records: SEPARABLE_RECORDS,
        x: "x",
        y: "y",
        maxIterations: 1,
      });
      expect(result.iterations).toBe(1);
    });
  });

  // -----------------------------------------------------------------------
  // forecast (Holt-Winters)
  // -----------------------------------------------------------------------

  describe("forecast()", () => {
    it("Holt's linear (no seasonality) extends a clean trend", () => {
      // y_i = 10 + 2i, i ∈ [0, 19]
      const records = Array.from({ length: 20 }, (_, i) => ({
        date: `2020-01-01T00:00:${String(i).padStart(2, "0")}.000Z`,
        value: 10 + 2 * i,
      }));
      const result = AnalyticsService.forecast({
        records,
        dateColumn: "date",
        valueColumn: "value",
        horizon: 5,
        trend: "additive",
      });
      // First forecast should be near y_20 = 50
      expect(Math.abs(result.forecast.values[0] - 50)).toBeLessThan(2);
    });

    it("additive seasonality recovers the seasonal pattern", () => {
      // y_i = 100 + 10·sin(2π·i/12), 48 monthly observations, no trend
      const records = Array.from({ length: 48 }, (_, i) => ({
        date: `2020-01-01T00:00:${String(i).padStart(2, "0")}.000Z`,
        value: 100 + 10 * Math.sin((2 * Math.PI * i) / 12),
      }));
      const result = AnalyticsService.forecast({
        records,
        dateColumn: "date",
        valueColumn: "value",
        horizon: 12,
        seasonalPeriod: 12,
        seasonality: "additive",
        trend: "none",
      });
      // i = 48 → sin(2π·48/12) = sin(8π) = 0 → y ≈ 100
      expect(Math.abs(result.forecast.values[0] - 100)).toBeLessThan(2);
    });

    it("MAPE is small for a clean signal", () => {
      const records = Array.from({ length: 48 }, (_, i) => ({
        date: `2020-01-01T00:00:${String(i).padStart(2, "0")}.000Z`,
        value: 100 + 10 * Math.sin((2 * Math.PI * i) / 12),
      }));
      const result = AnalyticsService.forecast({
        records,
        dateColumn: "date",
        valueColumn: "value",
        horizon: 12,
        seasonalPeriod: 12,
        seasonality: "additive",
        trend: "none",
      });
      expect(result.mape).toBeLessThan(5);
    });

    it("prediction intervals widen monotonically with horizon", () => {
      const records = Array.from({ length: 48 }, (_, i) => ({
        date: `2020-01-01T00:00:${String(i).padStart(2, "0")}.000Z`,
        value: 100 + 10 * Math.sin((2 * Math.PI * i) / 12),
      }));
      const result = AnalyticsService.forecast({
        records,
        dateColumn: "date",
        valueColumn: "value",
        horizon: 12,
        seasonalPeriod: 12,
        seasonality: "additive",
        trend: "none",
      });
      const widths = result.forecast.upper.map(
        (u, i) => u - result.forecast.lower[i]
      );
      for (let i = 1; i < widths.length; i++) {
        expect(widths[i]).toBeGreaterThanOrEqual(widths[i - 1]);
      }
    });

    it("multiplicative seasonality requires positive observations", () => {
      const records = Array.from({ length: 48 }, (_, i) => ({
        date: `2020-01-01T00:00:${String(i).padStart(2, "0")}.000Z`,
        value: i < 24 ? -1 : 1,
      }));
      expect(() =>
        AnalyticsService.forecast({
          records,
          dateColumn: "date",
          valueColumn: "value",
          horizon: 12,
          seasonalPeriod: 12,
          seasonality: "multiplicative",
        })
      ).toThrow(/multiplicative seasonality requires positive/);
    });

    it("rejects series shorter than 2 full seasons for seasonal models", () => {
      const records = Array.from({ length: 10 }, (_, i) => ({
        date: `2024-01-${String(i + 1).padStart(2, "0")}`,
        value: i,
      }));
      expect(() =>
        AnalyticsService.forecast({
          records,
          dateColumn: "date",
          valueColumn: "value",
          horizon: 5,
          seasonalPeriod: 8,
          seasonality: "additive",
        })
      ).toThrow(/at least 2 full seasons/);
    });

    it("returns the smoothing parameters used", () => {
      const records = Array.from({ length: 20 }, (_, i) => ({
        date: `2020-01-01T00:00:${String(i).padStart(2, "0")}.000Z`,
        value: 10 + 2 * i,
      }));
      const result = AnalyticsService.forecast({
        records,
        dateColumn: "date",
        valueColumn: "value",
        horizon: 3,
        alpha: 0.7,
        beta: 0.2,
        gamma: 0.3,
      });
      expect(result.parameters).toEqual({ alpha: 0.7, beta: 0.2, gamma: 0.3 });
    });

    it("default smoothing parameters are 0.5 / 0.1 / 0.1", () => {
      const records = Array.from({ length: 20 }, (_, i) => ({
        date: `2020-01-01T00:00:${String(i).padStart(2, "0")}.000Z`,
        value: 10 + 2 * i,
      }));
      const result = AnalyticsService.forecast({
        records,
        dateColumn: "date",
        valueColumn: "value",
        horizon: 3,
      });
      expect(result.parameters).toEqual({ alpha: 0.5, beta: 0.1, gamma: 0.1 });
    });
  });

  // -----------------------------------------------------------------------
  // forecastFromStream (#129 streaming fold) — must equal forecast()
  // -----------------------------------------------------------------------

  describe("forecastFromStream()", () => {
    type Rec = Record<string, unknown>;

    // Yield records in fixed-size batches, mimicking the cursor's paging.
    async function* asStream(records: Rec[], batchSize: number) {
      for (let i = 0; i < records.length; i += batchSize) {
        yield records.slice(i, i + batchSize);
      }
    }

    const expectAllClose = (a: number[], b: number[], digits = 8) => {
      expect(a).toHaveLength(b.length);
      a.forEach((v, i) => expect(v).toBeCloseTo(b[i], digits));
    };

    // Assert the online fold reproduces the whole-array agent-facing payload.
    const expectMatchesWholeArray = async (
      records: Rec[],
      params: Parameters<typeof AnalyticsService.forecast>[0],
      batchSize = 7
    ) => {
      const whole = AnalyticsService.forecast({ ...params, records });
      const streamed = await AnalyticsService.forecastFromStream(
        asStream(records, batchSize),
        params
      );
      expectAllClose(streamed.forecast.values, whole.forecast.values);
      expectAllClose(streamed.forecast.lower, whole.forecast.lower);
      expectAllClose(streamed.forecast.upper, whole.forecast.upper);
      expect(streamed.forecast.dates).toEqual(whole.forecast.dates);
      expect(streamed.parameters).toEqual(whole.parameters);
      expect(streamed.mape).toBeCloseTo(whole.mape, 8);
      return streamed;
    };

    const trendSeries = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        date: `2020-01-01T00:00:${String(i).padStart(2, "0")}.000Z`,
        value: 10 + 2 * i,
      }));

    const additiveSeasonalSeries = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        date: `2020-01-01T00:00:${String(i).padStart(2, "0")}.000Z`,
        value: 100 + 10 * Math.sin((2 * Math.PI * i) / 12),
      }));

    const multiplicativeSeasonalSeries = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        date: `2020-01-01T00:00:${String(i).padStart(2, "0")}.000Z`,
        value:
          100 * (1 + 0.2 * Math.sin((2 * Math.PI * i) / 12)) * (1 + i / 100),
      }));

    it("matches whole-array forecast for Holt's linear (no seasonality)", async () => {
      await expectMatchesWholeArray(trendSeries(20), {
        records: [],
        dateColumn: "date",
        valueColumn: "value",
        horizon: 5,
        trend: "additive",
      });
    });

    it("matches whole-array forecast for additive seasonality", async () => {
      await expectMatchesWholeArray(additiveSeasonalSeries(48), {
        records: [],
        dateColumn: "date",
        valueColumn: "value",
        horizon: 12,
        seasonalPeriod: 12,
        seasonality: "additive",
        trend: "none",
      });
    });

    it("matches whole-array forecast for multiplicative seasonality + trend", async () => {
      await expectMatchesWholeArray(multiplicativeSeasonalSeries(48), {
        records: [],
        dateColumn: "date",
        valueColumn: "value",
        horizon: 12,
        seasonalPeriod: 12,
        seasonality: "multiplicative",
        trend: "additive",
      });
    });

    it("matches whole-array forecast with custom smoothing parameters", async () => {
      await expectMatchesWholeArray(additiveSeasonalSeries(48), {
        records: [],
        dateColumn: "date",
        valueColumn: "value",
        horizon: 6,
        seasonalPeriod: 12,
        seasonality: "additive",
        trend: "additive",
        alpha: 0.7,
        beta: 0.2,
        gamma: 0.3,
        confidence: 0.9,
      });
    });

    it("is invariant to batch boundaries (chunk size doesn't change the result)", async () => {
      const records = additiveSeasonalSeries(48);
      const params = {
        records: [] as Rec[],
        dateColumn: "date",
        valueColumn: "value",
        horizon: 8,
        seasonalPeriod: 12,
        seasonality: "additive" as const,
        trend: "none" as const,
      };
      const r1 = await AnalyticsService.forecastFromStream(
        asStream(records, 1),
        params
      );
      const r5 = await AnalyticsService.forecastFromStream(
        asStream(records, 5),
        params
      );
      const rAll = await AnalyticsService.forecastFromStream(
        asStream(records, records.length),
        params
      );
      expect(r1.forecast.values).toEqual(r5.forecast.values);
      expect(r5.forecast.values).toEqual(rAll.forecast.values);
      expect(r1.mape).toEqual(rAll.mape);
    });

    it("skips non-numeric rows yet derives spacing from the last record's date", async () => {
      // 20-point trend, then a trailing row whose VALUE is non-numeric but
      // whose DATE jumps far ahead. extractNumericColumn drops the value, so
      // both paths fold the same 20 observations — but forecast-date spacing
      // is taken from the last two *records*, so the jump must be honored.
      const records: Rec[] = [
        ...trendSeries(20),
        { date: "2030-01-01T00:00:00.000Z", value: "n/a" },
      ];
      const streamed = await expectMatchesWholeArray(
        records,
        {
          records: [],
          dateColumn: "date",
          valueColumn: "value",
          horizon: 4,
          trend: "additive",
        },
        6
      );
      // 20 valid observations folded (the non-numeric row excluded).
      expect(streamed.count).toBe(20);
    });

    it("returns the reduced shape — no full-length series arrays", async () => {
      const streamed = await AnalyticsService.forecastFromStream(
        asStream(trendSeries(20), 7),
        {
          dateColumn: "date",
          valueColumn: "value",
          horizon: 3,
          trend: "additive",
        }
      );
      expect(streamed).not.toHaveProperty("observed");
      expect(streamed).not.toHaveProperty("fitted");
      expect(streamed).not.toHaveProperty("dates");
      expect(streamed.forecast.values).toHaveLength(3);
      expect(streamed.count).toBe(20);
    });

    it("rejects multiplicative seasonality with a non-positive observation", async () => {
      const records = Array.from({ length: 48 }, (_, i) => ({
        date: `2020-01-01T00:00:${String(i).padStart(2, "0")}.000Z`,
        value: i === 30 ? -1 : 100,
      }));
      await expect(
        AnalyticsService.forecastFromStream(asStream(records, 7), {
          dateColumn: "date",
          valueColumn: "value",
          horizon: 12,
          seasonalPeriod: 12,
          seasonality: "multiplicative",
        })
      ).rejects.toThrow(/multiplicative seasonality requires positive/);
    });

    it("rejects a series shorter than 2 full seasons (matches forecast)", async () => {
      const records = Array.from({ length: 10 }, (_, i) => ({
        date: `2024-01-${String(i + 1).padStart(2, "0")}`,
        value: i,
      }));
      await expect(
        AnalyticsService.forecastFromStream(asStream(records, 3), {
          dateColumn: "date",
          valueColumn: "value",
          horizon: 5,
          seasonalPeriod: 8,
          seasonality: "additive",
        })
      ).rejects.toThrow(/at least 2 full seasons/);
    });

    it("rejects a non-seasonal series shorter than 4 observations", async () => {
      const records = trendSeries(3);
      await expect(
        AnalyticsService.forecastFromStream(asStream(records, 2), {
          dateColumn: "date",
          valueColumn: "value",
          horizon: 2,
        })
      ).rejects.toThrow(/at least 4 observations/);
    });
  });

  // -----------------------------------------------------------------------
  // hypothesisTest
  // -----------------------------------------------------------------------

  describe("hypothesisTest()", () => {
    it("t_test_one_sample returns p ≈ 0 when sample mean is far from μ₀", () => {
      // n = 100 with mean ≈ 5; testing against μ = 0 should reject hard.
      const records = Array.from({ length: 100 }, (_, i) => ({
        x: 5 + (i % 5) * 0.01,
      }));
      const result = AnalyticsService.hypothesisTest({
        test: "t_test_one_sample",
        records,
        columnA: "x",
        mu: 0,
      });
      expect(result.pValue).toBeLessThan(1e-6);
      expect(result.df).toBe(99);
    });

    it("t_test_one_sample returns p ≈ 1 when sample mean ≈ μ₀", () => {
      // Symmetric data around 0 → t ≈ 0, p ≈ 1.
      const records = [-2, -1, 0, 1, 2].map((x) => ({ x }));
      const result = AnalyticsService.hypothesisTest({
        test: "t_test_one_sample",
        records,
        columnA: "x",
        mu: 0,
      });
      expect(result.statistic).toBeCloseTo(0, 9);
      expect(result.pValue).toBeCloseTo(1, 9);
      expect(result.df).toBe(4);
    });

    it("t_test_one_sample matches scipy on a [1..10] reference fixture", () => {
      // scipy.stats.ttest_1samp([1..10], 0): t ≈ 5.7446, p ≈ 0.000277, df = 9
      const records = Array.from({ length: 10 }, (_, i) => ({ x: i + 1 }));
      const result = AnalyticsService.hypothesisTest({
        test: "t_test_one_sample",
        records,
        columnA: "x",
        mu: 0,
      });
      expect(result.statistic).toBeCloseTo(5.7446, 3);
      expect(result.pValue).toBeCloseTo(0.000277, 4);
      expect(result.df).toBe(9);
    });

    it("t_test_two_sample returns small p when groups differ", () => {
      // a = [1..10], b = [5..14] — same shape, shifted by 4
      const records = Array.from({ length: 10 }, (_, i) => ({
        a: i + 1,
        b: i + 5,
      }));
      const result = AnalyticsService.hypothesisTest({
        test: "t_test_two_sample",
        records,
        columnA: "a",
        columnB: "b",
      });
      expect(result.pValue).toBeLessThan(0.05);
    });

    it("t_test_two_sample returns large p when groups are identical", () => {
      const records = Array.from({ length: 10 }, (_, i) => ({
        a: i + 1,
        b: i + 1,
      }));
      const result = AnalyticsService.hypothesisTest({
        test: "t_test_two_sample",
        records,
        columnA: "a",
        columnB: "b",
      });
      expect(result.statistic).toBeCloseTo(0, 9);
      expect(result.pValue).toBeGreaterThan(0.5);
    });

    it("t_test_paired returns small p for a uniform shift", () => {
      const records = [
        { a: 5, b: 6 },
        { a: 6, b: 7 },
        { a: 7, b: 8 },
        { a: 8, b: 9 },
        { a: 9, b: 10 },
      ];
      const result = AnalyticsService.hypothesisTest({
        test: "t_test_paired",
        records,
        columnA: "a",
        columnB: "b",
      });
      expect(Math.abs(result.statistic)).toBeGreaterThan(1);
      expect(result.pValue).toBeLessThan(0.001);
      expect(result.df).toBe(4);
    });

    it("t_test_paired errors on length mismatch", () => {
      // Build records where columnA has more numeric values than columnB.
      const records = [
        { a: 1, b: 2 },
        { a: 2, b: 3 },
        { a: 3 }, // b missing — extracted column will be shorter
      ] as Record<string, unknown>[];
      expect(() =>
        AnalyticsService.hypothesisTest({
          test: "t_test_paired",
          records,
          columnA: "a",
          columnB: "b",
        })
      ).toThrow(/columns must be same length/);
    });

    it("mann_whitney returns small p when distributions differ wildly", () => {
      const records = Array.from({ length: 10 }, (_, i) => ({
        a: i + 1,
        b: i + 100,
      }));
      const result = AnalyticsService.hypothesisTest({
        test: "mann_whitney",
        records,
        columnA: "a",
        columnB: "b",
      });
      expect(result.pValue).toBeLessThan(0.001);
      expect(result.df).toBeUndefined();
    });

    it("mann_whitney returns a non-significant p when distributions are equal", () => {
      const records = Array.from({ length: 10 }, (_, i) => ({
        a: i + 1,
        b: i + 1,
      }));
      const result = AnalyticsService.hypothesisTest({
        test: "mann_whitney",
        records,
        columnA: "a",
        columnB: "b",
      });
      // Fully-tied samples + simple-statistics' tie-handling quirk shift the
      // rank sum off its theoretical mean, so |z| is non-zero. The p-value
      // is well above the standard significance thresholds, which is what
      // the test really asserts. Tool description warns about heavy-tie
      // accuracy degradation.
      expect(result.pValue).toBeGreaterThan(0.5);
    });

    it("chi_squared on a textbook fixture returns the expected statistic", () => {
      // observed=[10,20,30,40], expected=[25,25,25,25]
      // χ² = (15²+5²+5²+15²)/25 = 500/25 = 20; df=3; p < 1e-3
      const result = AnalyticsService.hypothesisTest({
        test: "chi_squared",
        observed: [10, 20, 30, 40],
        expected: [25, 25, 25, 25],
      });
      expect(result.statistic).toBeCloseTo(20, 9);
      expect(result.df).toBe(3);
      expect(result.pValue).toBeLessThan(1e-3);
    });

    it("chi_squared with observed === expected gives p ≈ 1", () => {
      const result = AnalyticsService.hypothesisTest({
        test: "chi_squared",
        observed: [25, 25, 25, 25],
        expected: [25, 25, 25, 25],
      });
      expect(result.statistic).toBe(0);
      expect(result.pValue).toBeCloseTo(1, 9);
    });

    it("chi_squared honors a custom df override", () => {
      const result = AnalyticsService.hypothesisTest({
        test: "chi_squared",
        observed: [10, 20, 30, 40],
        expected: [25, 25, 25, 25],
        df: 2,
      });
      expect(result.df).toBe(2);
    });

    it("missing required input throws an error naming the test and field", () => {
      expect(() =>
        AnalyticsService.hypothesisTest({
          test: "t_test_two_sample",
          records: [{ a: 1, b: 2 }],
          columnA: "a",
          // columnB omitted
        })
      ).toThrow(/Missing input for test="t_test_two_sample".*columnB/);
    });
  });

  // -----------------------------------------------------------------------
  // Distribution CDFs (private helpers; tested via cast access)
  // -----------------------------------------------------------------------

  describe("distribution CDFs (private)", () => {
    /* eslint-disable @typescript-eslint/no-explicit-any */
    const svc = AnalyticsService as any;
    /* eslint-enable @typescript-eslint/no-explicit-any */

    it("tCDF(0, df) is 0.5 for any df", () => {
      for (const df of [1, 5, 10, 50, 100]) {
        expect(svc.tCDF(0, df)).toBeCloseTo(0.5, 9);
      }
    });

    it("tCDF matches scipy at df=10, t=1.812 (one-tailed 95%)", () => {
      // scipy.stats.t.cdf(1.812, 10) ≈ 0.95
      expect(svc.tCDF(1.812, 10)).toBeCloseTo(0.95, 3);
    });

    it("tCDF is symmetric: tCDF(-t, df) === 1 - tCDF(t, df)", () => {
      for (const [t, df] of [
        [0.5, 5],
        [1.5, 10],
        [2.0, 20],
        [3.0, 50],
      ]) {
        expect(svc.tCDF(-t, df)).toBeCloseTo(1 - svc.tCDF(t, df), 6);
      }
    });

    it("tCDF matches scipy at df=10, t=2.228 (two-tailed 95%)", () => {
      // scipy.stats.t.cdf(2.228, 10) ≈ 0.975
      expect(svc.tCDF(2.228, 10)).toBeCloseTo(0.975, 3);
    });

    it("chiSquaredCDF(0, df) is 0", () => {
      for (const df of [1, 5, 10, 100]) {
        expect(svc.chiSquaredCDF(0, df)).toBeCloseTo(0, 9);
      }
    });

    it("chiSquaredCDF matches scipy at df=5, x=11.07 (95th percentile)", () => {
      // scipy.stats.chi2.cdf(11.07, 5) ≈ 0.95
      expect(svc.chiSquaredCDF(11.07, 5)).toBeCloseTo(0.95, 3);
    });

    it("chiSquaredCDF matches scipy at df=5, x=15.09 (99th percentile)", () => {
      // scipy.stats.chi2.cdf(15.09, 5) ≈ 0.99
      expect(svc.chiSquaredCDF(15.09, 5)).toBeCloseTo(0.99, 3);
    });

    it("chiSquaredCDF is monotonic non-decreasing in x", () => {
      const df = 10;
      let prev = -Infinity;
      for (const x of [0, 1, 5, 10, 20, 50, 100]) {
        const v = svc.chiSquaredCDF(x, df);
        expect(v).toBeGreaterThanOrEqual(prev);
        prev = v;
      }
    });

    it("tInverseCDF(0.5, df) === 0 for any df", () => {
      for (const df of [1, 5, 10, 50, 100]) {
        expect(svc.tInverseCDF(0.5, df)).toBeCloseTo(0, 9);
      }
    });

    it("tInverseCDF(0.975, 10) ≈ 2.228 (scipy reference)", () => {
      // scipy.stats.t.ppf(0.975, 10) === 2.2281388519649385
      expect(svc.tInverseCDF(0.975, 10)).toBeCloseTo(2.228, 3);
    });

    it("tInverseCDF(0.95, large df) approaches the standard-normal 95th pctl", () => {
      // Standard normal: Φ⁻¹(0.95) ≈ 1.6449
      expect(svc.tInverseCDF(0.95, 1000)).toBeCloseTo(1.6449, 2);
    });
  });

  // ─────────────────────────────────────────────────────────────────────
  // Phase 3 slice 5 — AlaSQL surface deletion (cases 66-70)
  // ─────────────────────────────────────────────────────────────────────

  describe("AlaSQL surface deletion (slice 5)", () => {
    // Case 67
    it("does not export the cache surface (stationDatabases, getOrCreateDatabase, dropDatabase, cleanup)", () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const svc: Record<string, unknown> = AnalyticsService as any;
      for (const name of [
        "stationDatabases",
        "getOrCreateDatabase",
        "dropDatabase",
        "cleanup",
      ]) {
        expect(svc[name]).toBeUndefined();
      }
    });

    // Case 67
    it("does not expose any apply*/cache* surface", () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const svc: Record<string, unknown> = AnalyticsService as any;
      const applyMethods = [
        "applyRecordInsert",
        "applyRecordUpdate",
        "applyRecordDelete",
        "applyRecordInsertMany",
        "applyRecordUpdateMany",
        "applyRecordDeleteMany",
        "applyEntityInsert",
        "applyEntityUpdate",
        "applyEntityDelete",
        "applyEntityInsertMany",
        "applyEntityUpdateMany",
        "applyEntityDeleteMany",
        "applyColumnDefinitionInsert",
        "applyColumnDefinitionUpdate",
        "applyColumnDefinitionDelete",
        "applyFieldMappingInsert",
        "applyFieldMappingUpdate",
        "applyFieldMappingDelete",
        "applyFieldMappingInsertMany",
        "applyFieldMappingUpdateMany",
        "applyFieldMappingDeleteMany",
        "cacheInsert",
        "cacheUpsert",
        "cacheDelete",
        "cacheBatchInsert",
        "cacheBatchUpsert",
        "cacheBatchDelete",
      ];
      for (const m of applyMethods) {
        expect(svc[m]).toBeUndefined();
      }
    });

    // Case 68
    it("loadStation returns metadata-only — no `records` map field", async () => {
      mockFindByStationId.mockResolvedValue(STATION_INSTANCES);
      mockFindByConnectorInstanceId
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]);
      mockFindFieldMappingsByEntityIds.mockResolvedValue(new Map());

      const result = await AnalyticsService.loadStation(STATION_ID, ORG_ID);

      expect("records" in result).toBe(false);
      expect(result).toEqual({
        entities: [],
        entityGroups: [],
      });
    });

    // Case 69
    it("alasql is not declared as a runtime dependency in apps/api/package.json", async () => {
      const fs = await import("node:fs/promises");
      const path = await import("node:path");
      const url = await import("node:url");
      const here = path.dirname(url.fileURLToPath(import.meta.url));
      const pkg = JSON.parse(
        await fs.readFile(path.resolve(here, "../../../package.json"), "utf8")
      ) as { dependencies?: Record<string, string> };
      expect(pkg.dependencies?.alasql).toBeUndefined();
    });

    // Case 70 — each mutation tool no longer references AnalyticsService.apply*
    it("no mutation tool issues an AnalyticsService.apply* call", async () => {
      const fs = await import("node:fs/promises");
      const path = await import("node:path");
      const url = await import("node:url");
      const here = path.dirname(url.fileURLToPath(import.meta.url));
      const toolsDir = path.resolve(here, "../../tools");
      const files = [
        "entity-record-create.tool.ts",
        "entity-record-update.tool.ts",
        "entity-record-delete.tool.ts",
        "field-mapping-create.tool.ts",
        "field-mapping-update.tool.ts",
        "field-mapping-delete.tool.ts",
        "connector-entity-create.tool.ts",
        "connector-entity-update.tool.ts",
        "connector-entity-delete.tool.ts",
      ];
      for (const f of files) {
        const src = await fs.readFile(path.join(toolsDir, f), "utf8");
        expect(src).not.toMatch(/AnalyticsService\.apply/);
        expect(src).not.toMatch(/AnalyticsService\.cache/);
      }
    });
  });
});
