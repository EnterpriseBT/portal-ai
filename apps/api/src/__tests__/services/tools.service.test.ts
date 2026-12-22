/* eslint-disable @typescript-eslint/no-explicit-any */
import { jest, describe, it, expect, beforeEach } from "@jest/globals";

import { writeFileSync } from "node:fs";

import { asSchema, type Tool } from "ai";

import { BUILTIN_TOOLPACKS } from "@portalai/core/registries";
import { ApiCode } from "../../constants/api-codes.constants.js";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockFindById_station = jest.fn<() => Promise<unknown>>();
const mockFindByStationId_instances = jest.fn<() => Promise<unknown[]>>();
const mockFindByStationId_tools = jest.fn<() => Promise<unknown[]>>();
const mockFindByConnectorInstanceId = jest.fn<() => Promise<unknown[]>>();
const mockFindFieldMappingsByEntityIds =
  jest.fn<() => Promise<Map<string, unknown[]>>>();
const mockFindByConnectorEntityId_records = jest.fn<() => Promise<unknown[]>>();
const mockFindByConnectorEntityId_members = jest.fn<() => Promise<unknown[]>>();
const mockFindByEntityGroupId = jest.fn<() => Promise<unknown[]>>();
const mockFindById_group = jest.fn<() => Promise<unknown>>();
const mockFindManyByIds_orgPacks = jest.fn<() => Promise<unknown[]>>();
const mockFindById_org = jest.fn<() => Promise<unknown>>();

// Mock direct db import for _connector_instances metadata query in loadStation
const _mockSelectChain = {
  from: () => _mockSelectChain,
  where: () => Promise.resolve([]),
};
jest.unstable_mockModule("../../db/client.js", () => ({
  db: { select: () => _mockSelectChain },
  // Pulled in transitively via the rbac_management tools' services
  // (SyncLockService's advisory locks reserve a dedicated connection). #629.
  reserveConnection: jest.fn(),
  connectDatabase: jest.fn(),
  closeDatabase: jest.fn(),
}));

jest.unstable_mockModule("../../services/db.service.js", () => ({
  DbService: {
    repository: {
      stations: { findById: mockFindById_station },
      stationInstances: { findByStationId: mockFindByStationId_instances },
      connectorEntities: {
        findByConnectorInstanceId: mockFindByConnectorInstanceId,
        findFieldMappingsByEntityIds: mockFindFieldMappingsByEntityIds,
      },
      entityRecords: {
        findByConnectorEntityId: mockFindByConnectorEntityId_records,
        findHydratedMany: mockFindByConnectorEntityId_records,
      },
      entityGroupMembers: {
        findByConnectorEntityId: mockFindByConnectorEntityId_members,
        findByEntityGroupId: mockFindByEntityGroupId,
      },
      entityGroups: { findById: mockFindById_group },
      columnDefinitions: {
        findByOrganizationId: jest
          .fn<() => Promise<unknown[]>>()
          .mockResolvedValue([]),
      },
      stationToolpacks: { findByStationId: mockFindByStationId_tools },
      organizationToolpacks: { findManyByIds: mockFindManyByIds_orgPacks },
      organizations: { findById: mockFindById_org },
      // #629: buildAnalyticsTools resolves the caller's roles for the
      // permission gate (mocked no-op below).
      userRole: {
        findEffectiveRoleNames: jest
          .fn<() => Promise<string[]>>()
          .mockResolvedValue([]),
      },
    },
  },
}));

// #629: the permission gate + its loadSet are exercised in their own suites
// (permission-gate.service.test). Here they are no-ops, so every write tool
// reaches the cost wrap inside them (#811: the cost gate is applied first, so
// it wraps innermost).
jest.unstable_mockModule("../../services/permission-gate.service.js", () => ({
  wrapWithPermissionGate: jest.fn(),
}));
// #769: the lock gate has its own suite (lock-gate.service.test); here it's a
// spy so the guards below can assert it's applied, and in which order.
const mockWrapWithLockGate = jest.fn();
jest.unstable_mockModule("../../services/lock-gate.service.js", () => ({
  wrapWithLockGate: mockWrapWithLockGate,
}));
jest.unstable_mockModule("../../services/permission.service.js", () => ({
  // #1248: reached through the pin definer service's import chain.
  GroupNotFoundForPrincipalError: class extends Error {},
  PermissionService: {
    loadSet: jest.fn<() => Promise<unknown>>().mockResolvedValue({}),
  },
}));

// #214: the builder resolves the org's tier policy for entitlement
// filtering. Mocked per-case; the default (set in setupStationMocks) is
// fully permissive with unlimited allocations so the cost-gate paths the
// mock also feeds (checkAdmission/commitCharge) stay off Redis/DB.
const mockResolveTier = jest.fn<() => Promise<unknown>>();
jest.unstable_mockModule("../../services/tier.service.js", () => ({
  TierService: {
    resolveTier: mockResolveTier,
    invalidate: jest.fn(),
    periodIdFor: jest.fn(() => "2026-07"),
    tierPolicyFromRow: jest.fn(),
    DEFAULT_TIER: "standard",
  },
}));

// Mock tavily + environment for web_search
const mockTavilySearch = jest.fn<() => Promise<unknown>>();
jest.unstable_mockModule("@tavily/core", () => ({
  tavily: () => ({ search: mockTavilySearch }),
}));
jest.unstable_mockModule("../../environment.js", () => ({
  environment: {
    TAVILY_API_KEY: "test-key",
    LOG_LEVEL: "silent",
    LOG_FORMAT: "json",
    TOOLPACK_RUNTIME_MAX_RESPONSE_BYTES: 1024 * 1024,
    OUTBOUND_ALLOWED_PRIVATE_HOSTS: undefined,
    TOOLPACK_DISABLE_SIGNING: false,
  },
}));

// Mock resolve-capabilities for entity_management pack
const mockResolveStationCapabilities = jest.fn<() => Promise<unknown[]>>();
jest.unstable_mockModule("../../utils/resolve-capabilities.util.js", () => ({
  resolveStationCapabilities: mockResolveStationCapabilities,
  assertStationScope: jest.fn(),
  assertWriteCapability: jest.fn(),
  // #827: the entity-create tool scopes by the station's reach.
  stationReach: jest.fn(async () => ({ instanceIds: [], entityIds: [] })),
  resolveCapabilities: jest.fn(),
  // station_context / portal.service call this; the tools.service test never
  // reaches that code path, so an empty resolution is fine.
  resolveEntityCapabilities: jest.fn(async () => ({})),
}));

// Mock the logger so the #184 cost-gate capability warn is observable.
const mockLoggerWarn = jest.fn();
jest.unstable_mockModule("../../utils/logger.util.js", () => {
  const stub = {
    info: jest.fn(),
    warn: mockLoggerWarn,
    error: jest.fn(),
    debug: jest.fn(),
    trace: jest.fn(),
    fatal: jest.fn(),
  };
  return {
    createLogger: () => ({ ...stub, child: () => stub }),
    errorSummary: (err: unknown) => String(err),
  };
});

// Mock fetch for webhook tests
const mockFetch =
  jest.fn<(url: string, options?: Record<string, any>) => Promise<unknown>>();
(globalThis as any).fetch = mockFetch;

// #931: callWebhook goes through guardedFetch, which calls this mock (the
// mock ignores its dispatcher), so no DNS lookup happens here.

const { ToolService, BUILTIN_TOOL_NAMES, buildCompanions } =
  await import("../../services/tools.service.js");
const { ALL_TOOL_CAPABILITIES } = await import("@portalai/core/registries");
const { CostGateService } = await import("../../services/cost-gate.service.js");
const { PortalSqlHandleService } =
  await import("../../services/portal-sql-handle.service.js");
const { ApiError } = await import("../../services/http.service.js");
const buildAnalyticsTools = ToolService.buildAnalyticsTools.bind(ToolService);
// #658: resolve_identity registration resolves the caller's granted views.
// Spy on the real singleton (mocking the module would break its other
// importers); each case seeds the views it needs.
const { PortalSqlService } =
  await import("../../services/portal-sql.service.js");
const mockResolveGrantedViewColumns = jest.spyOn(
  PortalSqlService,
  "resolveGrantedViewColumns"
);
const { ResolveIdentityTool } =
  await import("../../tools/resolve-identity.tool.js");
const callWebhook = ToolService.callWebhook.bind(ToolService);
const { environment: mockedEnvironment } = await import("../../environment.js");
const { buildSystemPrompt } = await import("../../prompts/system.prompt.js");
const {
  ALL_BUILTIN_PACKS,
  PLAYGROUND_FIXTURE,
  PROMPT_CHAR_BUDGETS,
  TOOL_CHAR_BUDGETS,
} = await import("./agent-prefix.budgets.js");

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const STATION_ID = "station-001";
const ORG_ID = "org-001";

function makeStation() {
  return {
    id: STATION_ID,
    organizationId: ORG_ID,
    name: "Test Station",
    description: null,
    created: Date.now(),
    createdBy: "user-001",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
  };
}

function makeToolpackRows(slugs: string[]) {
  return slugs.map((slug, idx) => ({
    id: `stp-${idx + 1}`,
    stationId: STATION_ID,
    builtinSlug: slug,
    organizationToolpackId: null,
    created: Date.now(),
    createdBy: "user-001",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
  }));
}

const ENTITIES = [
  {
    id: "ent-1",
    key: "customers",
    label: "Customers",
    connectorInstanceId: "ci-1",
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
        sourceField: "Name",
        columnDefinition: { key: "name", label: "Name", type: "string" },
      },
    ],
  ],
]);

const CUSTOMER_RECORDS = [
  { id: "r1", normalizedData: { name: "Alice" } },
  { id: "r2", normalizedData: { name: "Bob" } },
];

const ALL_PACK_SLUGS = [
  "data_query",
  "visualize",
  "statistics",
  "regression",
  "financial",
  "web_search",
  "entity_management",
  "rbac_management",
  "view_management",
  "gis",
  "help",
  "member_management",
  "tag_management",
];

/** A TierPolicy with the given entitlements. Allocations are unlimited so
 *  the (module-mock-fed) cost gate never touches Redis/DB in unit tests. */
function makePolicy(
  entitlements = { builtinToolpacks: ALL_PACK_SLUGS, customToolpacks: true }
) {
  return {
    tier: "standard",
    period: { kind: "monthly" as const, anchorDay: 1 },
    allocations: {
      free: { unitsPerPeriod: null, ratePerMin: null },
      metered: { unitsPerPeriod: null, ratePerMin: null },
      expensive: { unitsPerPeriod: null, ratePerMin: null },
    },
    perToolCaps: null,
    agentTurns: { perMin: null, perDay: null },
    overage: "hard-deny" as const,
    entitlements,
  };
}

function setupStationMocks(toolPacks: string[]) {
  mockFindById_org.mockResolvedValue({ id: ORG_ID, tier: "standard" });
  mockResolveTier.mockResolvedValue(makePolicy());
  mockFindById_station.mockResolvedValue(makeStation());
  mockFindByStationId_instances.mockResolvedValue([
    { id: "si-1", stationId: STATION_ID, connectorInstanceId: "ci-1" },
  ]);
  mockFindByConnectorInstanceId.mockResolvedValue(ENTITIES);
  mockFindFieldMappingsByEntityIds.mockResolvedValue(FIELD_MAPPINGS_MAP);
  mockFindByConnectorEntityId_records.mockResolvedValue(CUSTOMER_RECORDS);
  mockFindByConnectorEntityId_members.mockResolvedValue([]);
  mockFindByStationId_tools.mockResolvedValue(makeToolpackRows(toolPacks));
  mockFindManyByIds_orgPacks.mockResolvedValue([]);
  // Default: the caller can read nothing (fail-closed); cases that expect
  // resolve_identity grant views explicitly.
  mockResolveGrantedViewColumns.mockResolvedValue({
    set: {} as never,
    views: [],
  });
}

/** A granted view over `entityId` whose readable columns are `normalizedKeys`. */
function grantedView(entityId: string, ...normalizedKeys: string[]) {
  return {
    view: {
      id: `view-${entityId}`,
      key: `v_${entityId}`,
      connectorEntityId: entityId,
    },
    columns: normalizedKeys.map((normalizedKey) => ({ normalizedKey })),
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("buildAnalyticsTools()", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFetch.mockReset();
  });

  it("registers the visualize_d3 cost resolver at 80 units/call (#499)", async () => {
    setupStationMocks(["visualize"]);
    const { AiModelSelectionService } =
      await import("../../services/ai-model-selection.service.js");
    const spy = jest
      .spyOn(AiModelSelectionService, "accountFor")
      .mockResolvedValue("platform");
    await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");
    const { COST_RESOLVERS } =
      await import("../../services/cost-gate.service.js");
    await expect(
      Promise.resolve(
        COST_RESOLVERS["visualize_d3"]?.({}, { organizationId: "org-other" })
      )
    ).resolves.toBe(80);
    // The registry is process-wide: the resolver asks about the calling org,
    // not the org whose tools registered it.
    expect(spy).toHaveBeenCalledWith("org-other", "chart_codegen");
    spy.mockRestore();
  });

  it("charges visualize_d3 1 unit while chart codegen runs on the org's account (#1181)", async () => {
    setupStationMocks(["visualize"]);
    const { AiModelSelectionService } =
      await import("../../services/ai-model-selection.service.js");
    const spy = jest
      .spyOn(AiModelSelectionService, "accountFor")
      .mockResolvedValue("org");
    await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");
    const { COST_RESOLVERS } =
      await import("../../services/cost-gate.service.js");
    await expect(
      Promise.resolve(
        COST_RESOLVERS["visualize_d3"]?.({}, { organizationId: ORG_ID })
      )
    ).resolves.toBe(1);
    spy.mockRestore();
  });

  it("charges visualize_d3 the full 80 units when the account can't be read (#1181)", async () => {
    setupStationMocks(["visualize"]);
    const { AiModelSelectionService } =
      await import("../../services/ai-model-selection.service.js");
    const spy = jest
      .spyOn(AiModelSelectionService, "accountFor")
      .mockRejectedValue(new Error("db down"));
    await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");
    const { COST_RESOLVERS } =
      await import("../../services/cost-gate.service.js");
    await expect(
      Promise.resolve(
        COST_RESOLVERS["visualize_d3"]?.({}, { organizationId: ORG_ID })
      )
    ).resolves.toBe(80);
    spy.mockRestore();
  });

  // -----------------------------------------------------------------------
  // Pack gating
  // -----------------------------------------------------------------------

  it("should register data_query tools when data_query pack is selected", async () => {
    setupStationMocks(["data_query"]);
    const tools = await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");

    expect(tools.sql_query).toBeDefined();
    // resolve_identity omitted because no entity groups
    expect(tools.resolve_identity).toBeUndefined();
    // Other pack tools should be absent
    expect(tools.cluster).toBeUndefined();
    expect(tools.regression).toBeUndefined();
    expect(tools.npv).toBeUndefined();
  });

  it("should register statistics tools when statistics pack is selected", async () => {
    setupStationMocks(["statistics"]);
    const tools = await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");

    expect(tools.cluster).toBeDefined();
    expect(tools.hypothesis_test).toBeDefined();
    // data_query tools should be absent
    expect(tools.sql_query).toBeUndefined();
  });

  it("should register regression tools when regression pack is selected", async () => {
    setupStationMocks(["regression"]);
    const tools = await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");

    expect(tools.regression).toBeDefined();
    expect(tools.forecast).toBeDefined();
    // Other tools absent
    expect(tools.sql_query).toBeUndefined();
    expect(tools.npv).toBeUndefined();
  });

  it("should register financial tools when financial pack is selected", async () => {
    setupStationMocks(["financial"]);
    const tools = await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");

    expect(tools.technical_indicator).toBeDefined();
    expect(tools.npv).toBeDefined();
    expect(tools.irr).toBeDefined();
    expect(tools.amortize).toBeDefined();
    expect(tools.var_cvar).toBeDefined();
    expect(tools.portfolio_metrics).toBeDefined();
    // Other tools absent
    expect(tools.sql_query).toBeUndefined();
  });

  it("should register web_search tool when web_search pack is selected", async () => {
    setupStationMocks(["web_search"]);

    const tools = await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");

    expect(tools.web_search).toBeDefined();
  });

  it("should register tools from all selected packs", async () => {
    setupStationMocks([
      "data_query",
      "statistics",
      "regression",
      "financial",
      "web_search",
    ]);

    const tools = await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");

    // data_query
    expect(tools.sql_query).toBeDefined();
    // statistics
    expect(tools.cluster).toBeDefined();
    expect(tools.hypothesis_test).toBeDefined();
    // regression
    expect(tools.regression).toBeDefined();
    expect(tools.forecast).toBeDefined();
    // financial
    expect(tools.technical_indicator).toBeDefined();
    expect(tools.npv).toBeDefined();
    expect(tools.irr).toBeDefined();
    expect(tools.amortize).toBeDefined();
    expect(tools.var_cvar).toBeDefined();
    expect(tools.portfolio_metrics).toBeDefined();
    // web_search
    expect(tools.web_search).toBeDefined();
  });

  // -----------------------------------------------------------------------
  // Universal tools (no pack gate)
  // -----------------------------------------------------------------------

  it("auto-attaches the station_context pack tools regardless of what's recorded", async () => {
    // `current_time` + `station_context` live in the always-attached
    // station_context pack — the agent needs temporal context and
    // on-demand id lookup whether or not data_query /
    // entity_management / etc. are enabled.
    for (const pack of [
      "data_query",
      "statistics",
      "regression",
      "financial",
      "web_search",
    ]) {
      setupStationMocks([pack]);
      mockResolveStationCapabilities.mockResolvedValue([]);
      const tools = await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");
      expect(tools.current_time).toBeDefined();
      expect(tools.station_context).toBeDefined();
    }
  });

  // -----------------------------------------------------------------------
  // resolve_identity conditional registration
  // -----------------------------------------------------------------------

  it("should register resolve_identity when data_query pack AND ≥1 entity group has ≥2 loaded members", async () => {
    setupStationMocks(["data_query"]);

    // Add a second entity so we can have 2 loaded members
    mockFindByConnectorInstanceId.mockResolvedValue([
      ...ENTITIES,
      {
        id: "ent-2",
        key: "orders",
        label: "Orders",
        connectorInstanceId: "ci-1",
      },
    ]);
    mockFindFieldMappingsByEntityIds.mockResolvedValue(
      new Map([
        ...FIELD_MAPPINGS_MAP,
        [
          "ent-2",
          [
            {
              id: "fm-2",
              connectorEntityId: "ent-2",
              columnDefinitionId: "cd-2",
              columnDefinition: {
                key: "order_id",
                label: "Order ID",
                type: "string",
              },
            },
          ],
        ],
      ])
    );
    mockFindByConnectorEntityId_records
      .mockResolvedValueOnce(CUSTOMER_RECORDS)
      .mockResolvedValueOnce([
        { id: "r3", normalizedData: { order_id: "O001" } },
      ]);

    // Entity group with 2 loaded members
    const groupId = "eg-1";
    mockFindByConnectorEntityId_members
      .mockResolvedValueOnce([
        { id: "egm-1", entityGroupId: groupId, connectorEntityId: "ent-1" },
      ])
      .mockResolvedValueOnce([
        { id: "egm-2", entityGroupId: groupId, connectorEntityId: "ent-2" },
      ]);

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
        isPrimary: true,
        connectorEntity: ENTITIES[0],
        fieldMapping: { id: "fm-1" },
        columnDefinition: { key: "customer_id", label: "Customer ID" },
      },
      {
        id: "egm-2",
        entityGroupId: groupId,
        connectorEntityId: "ent-2",
        isPrimary: false,
        connectorEntity: { id: "ent-2", key: "orders" },
        fieldMapping: { id: "fm-2" },
        columnDefinition: { key: "customer_id", label: "Customer ID" },
      },
    ]);

    mockResolveGrantedViewColumns.mockResolvedValue({
      set: {} as never,
      views: [
        grantedView("ent-1", "customer_id"),
        grantedView("ent-2", "customer_id"),
      ] as never,
    });

    const tools = await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");
    expect(tools.resolve_identity).toBeDefined();
    expect(mockResolveGrantedViewColumns).toHaveBeenCalledWith(
      { kind: "station", stationId: STATION_ID },
      ORG_ID,
      { type: "user", userId: "user-001" }
    );
  });

  it("should NOT register resolve_identity when data_query pack is selected but no entity groups have ≥2 loaded members", async () => {
    setupStationMocks(["data_query"]);
    // Default mock: no entity group members
    const tools = await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");
    expect(tools.resolve_identity).toBeUndefined();
  });

  it("#658: does NOT register resolve_identity when the caller can see no group (views don't cover it)", async () => {
    setupStationMocks(["data_query"]);
    mockFindByConnectorInstanceId.mockResolvedValue([
      ...ENTITIES,
      {
        id: "ent-2",
        key: "orders",
        label: "Orders",
        connectorInstanceId: "ci-1",
      },
    ]);
    mockFindByConnectorEntityId_members
      .mockResolvedValueOnce([
        { id: "egm-1", entityGroupId: "eg-1", connectorEntityId: "ent-1" },
      ])
      .mockResolvedValueOnce([
        { id: "egm-2", entityGroupId: "eg-1", connectorEntityId: "ent-2" },
      ]);
    mockFindById_group.mockResolvedValue({
      id: "eg-1",
      name: "Customer Identity",
      organizationId: ORG_ID,
    });
    mockFindByEntityGroupId.mockResolvedValue([
      {
        id: "egm-1",
        entityGroupId: "eg-1",
        connectorEntityId: "ent-1",
        isPrimary: true,
        fieldMapping: { id: "fm-1", normalizedKey: "customer_id" },
        columnDefinition: { key: "customer_id", label: "Customer ID" },
      },
      {
        id: "egm-2",
        entityGroupId: "eg-1",
        connectorEntityId: "ent-2",
        isPrimary: false,
        fieldMapping: { id: "fm-2", normalizedKey: "customer_id" },
        columnDefinition: { key: "customer_id", label: "Customer ID" },
      },
    ]);
    // The caller's view over ent-2 cannot read the link column.
    mockResolveGrantedViewColumns.mockResolvedValue({
      set: {} as never,
      views: [
        grantedView("ent-1", "customer_id"),
        grantedView("ent-2", "amount"),
      ] as never,
    });

    const tools = await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");
    expect(tools.resolve_identity).toBeUndefined();
  });

  it("#658: fails closed — a view-resolution error means no resolve_identity", async () => {
    setupStationMocks(["data_query"]);
    mockFindByConnectorInstanceId.mockResolvedValue([
      ...ENTITIES,
      {
        id: "ent-2",
        key: "orders",
        label: "Orders",
        connectorInstanceId: "ci-1",
      },
    ]);
    mockFindByConnectorEntityId_members
      .mockResolvedValueOnce([
        { id: "egm-1", entityGroupId: "eg-1", connectorEntityId: "ent-1" },
      ])
      .mockResolvedValueOnce([
        { id: "egm-2", entityGroupId: "eg-1", connectorEntityId: "ent-2" },
      ]);
    mockFindById_group.mockResolvedValue({
      id: "eg-1",
      name: "Customer Identity",
      organizationId: ORG_ID,
    });
    mockFindByEntityGroupId.mockResolvedValue([
      {
        id: "egm-1",
        entityGroupId: "eg-1",
        connectorEntityId: "ent-1",
        isPrimary: true,
        fieldMapping: { id: "fm-1", normalizedKey: "customer_id" },
        columnDefinition: { key: "customer_id", label: "Customer ID" },
      },
      {
        id: "egm-2",
        entityGroupId: "eg-1",
        connectorEntityId: "ent-2",
        isPrimary: false,
        fieldMapping: { id: "fm-2", normalizedKey: "customer_id" },
        columnDefinition: { key: "customer_id", label: "Customer ID" },
      },
    ]);
    mockResolveGrantedViewColumns.mockRejectedValue(new Error("db down"));

    const tools = await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");
    expect(tools.resolve_identity).toBeUndefined();
  });

  it("#658: the resolve_identity mirror description matches the tool (and names viewKey/truncated)", () => {
    const mirror = BUILTIN_TOOLPACKS.flatMap((p) => p.tools).find(
      (t) => t.name === "resolve_identity"
    );
    const toolDescription = new ResolveIdentityTool().description;
    expect(mirror?.description).toBe(toolDescription);
    for (const term of ["viewKey", "truncated", "sql_query"]) {
      expect(toolDescription).toContain(term);
    }
  });

  // -----------------------------------------------------------------------
  // Pack-less stations (#367)
  //
  // This used to throw "Station must have at least one tool pack enabled".
  // That throw fired *before* the always-available block, so a station with
  // no packs configured got no tools at all — not even current_time or
  // station_context — and the session failed outright. It was also exactly
  // the station whose user most needs orientation. The builder now falls
  // through to the system tools, which is the same session shape the code
  // already produced for a station whose every configured pack is unentitled.
  // -----------------------------------------------------------------------

  it("should build the system tools when no toolpacks are enabled", async () => {
    setupStationMocks([]);

    const tools = await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");

    // #1050: platform_help is the help pack's now, not a system tool.
    expect(Object.keys(tools).sort()).toEqual([
      "current_time",
      "period_lookup",
      "station_context",
    ]);
  });

  it("doesn't build platform_help on a station without the help pack (#1050)", async () => {
    setupStationMocks(["data_query"]);

    const tools = await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");

    expect(tools.platform_help).toBeUndefined();
    expect(tools.current_time).toBeDefined();
    expect(tools.station_context).toBeDefined();
  });

  it("builds platform_help on a station with the help pack (#1050)", async () => {
    setupStationMocks(["help"]);

    const tools = await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");

    expect(Object.keys(tools).sort()).toEqual([
      "current_time",
      "period_lookup",
      "platform_help",
      "station_context",
    ]);
  });

  // #1370: function_lookup is sql_query's declared companion, not a
  // system tool every session gets.
  it("builds function_lookup with sql_query, once (#1370)", async () => {
    setupStationMocks(["data_query"]);

    const tools = await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");

    expect(tools.sql_query).toBeDefined();
    expect(tools.function_lookup).toBeDefined();
  });

  it("doesn't build function_lookup without a tool that declares it (#1370)", async () => {
    setupStationMocks(["help", "visualize"]);

    const tools = await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");

    expect(tools.sql_query).toBeUndefined();
    expect(tools.function_lookup).toBeUndefined();
  });

  it("buildCompanions builds each declared companion once and nothing else (#1370)", () => {
    const tools: Record<string, Tool> = { sql_query: {} as Tool };
    const ctx = { stationId: "s", organizationId: "o", userId: "u" };
    buildCompanions(tools, ALL_TOOL_CAPABILITIES, ctx);
    const first = tools.function_lookup;
    buildCompanions(tools, ALL_TOOL_CAPABILITIES, ctx);

    expect(Object.keys(tools).sort()).toEqual(["function_lookup", "sql_query"]);
    expect(tools.function_lookup).toBe(first);
  });

  it("should declare platform_help to the cost gate as free", async () => {
    // Free is immune by contract — never charged, never denied, never
    // rate-limited, even under an exhausted quota. That short-circuit lives
    // inside CostGateService and is tested there; what this asserts is the
    // half this file owns: the wrap tells the gate the tool is free. (Mocking
    // checkAdmission to deny would bypass the very logic under test.)
    setupStationMocks(["help"]);
    const spy = jest.spyOn(CostGateService, "checkAdmission");

    try {
      const tools = await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");
      await (
        tools.platform_help as { execute: (i: unknown, o: unknown) => unknown }
      ).execute({ question: "what can I do here" }, {});

      const call = spy.mock.calls.find(
        (args) =>
          (args[0] as { toolName?: string })?.toolName === "platform_help"
      );
      expect(call).toBeDefined();
      expect((call![0] as { costHint?: string }).costHint).toBe("free");
    } finally {
      spy.mockRestore();
    }
  });

  // -----------------------------------------------------------------------
  // Custom toolpacks (phase 2)
  // -----------------------------------------------------------------------

  // Case 107
  it("exposes a custom pack's tools when its station_toolpack row is enabled", async () => {
    setupStationMocks(["data_query"]);
    mockFindByStationId_tools.mockResolvedValue([
      ...makeToolpackRows(["data_query"]),
      {
        id: "stp-custom",
        stationId: STATION_ID,
        builtinSlug: null,
        organizationToolpackId: "otp-1",
        created: Date.now(),
        createdBy: "user-001",
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      },
    ]);
    mockFindManyByIds_orgPacks.mockResolvedValue([
      {
        id: "otp-1",
        organizationId: ORG_ID,
        name: "customer_intel",
        endpoints: {
          schema: "https://example.com/schema",
          runtime: "https://example.com/runtime",
        },
        authHeaders: null,
        tools: [
          {
            name: "lookup_company",
            description: "Look up a company.",
            parameterSchema: { type: "object", properties: {} },
          },
        ],
      },
    ]);

    const tools = await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");
    expect(tools.sql_query).toBeDefined();
    expect(tools.lookup_company).toBeDefined();
  });

  // Case 108
  it("the custom tool's execute POSTs {tool, input} with auth headers to the runtime URL", async () => {
    setupStationMocks(["data_query"]);
    mockFindByStationId_tools.mockResolvedValue([
      ...makeToolpackRows(["data_query"]),
      {
        id: "stp-custom",
        stationId: STATION_ID,
        builtinSlug: null,
        organizationToolpackId: "otp-1",
        created: Date.now(),
        createdBy: "user-001",
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      },
    ]);
    mockFindManyByIds_orgPacks.mockResolvedValue([
      {
        id: "otp-1",
        organizationId: ORG_ID,
        name: "customer_intel",
        endpoints: {
          schema: "https://example.com/schema",
          runtime: "https://example.com/runtime",
        },
        authHeaders: { "X-Api-Key": "secret123" },
        tools: [
          {
            name: "lookup_company",
            description: "Look up a company.",
            parameterSchema: {
              type: "object",
              properties: { domain: { type: "string" } },
            },
          },
        ],
      },
    ]);

    const respText = JSON.stringify({ name: "Acme" });
    mockFetch.mockResolvedValue({
      ok: true,
      headers: new Map([["content-length", String(respText.length)]]),
      text: async () => respText,
      body: undefined,
    });

    const tools = await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");
    const execute = (tools.lookup_company as any).execute;
    const result = await execute({ domain: "acme.com" });

    expect(result).toEqual({ name: "Acme" });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, options] = mockFetch.mock.calls[0];
    expect(url).toBe("https://example.com/runtime");
    expect(options!.method).toBe("POST");
    expect(options!.headers["X-Api-Key"]).toBe("secret123");
    expect(JSON.parse(options!.body)).toEqual({
      tool: "lookup_company",
      input: { domain: "acme.com" },
    });
  });

  // Case 109
  it("throws when two enabled custom packs both define the same tool name", async () => {
    setupStationMocks(["data_query"]);
    mockFindByStationId_tools.mockResolvedValue([
      ...makeToolpackRows(["data_query"]),
      {
        id: "stp-a",
        stationId: STATION_ID,
        builtinSlug: null,
        organizationToolpackId: "otp-a",
        created: Date.now(),
        createdBy: "user-001",
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      },
      {
        id: "stp-b",
        stationId: STATION_ID,
        builtinSlug: null,
        organizationToolpackId: "otp-b",
        created: Date.now(),
        createdBy: "user-001",
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      },
    ]);
    const tool = {
      name: "lookup_company",
      description: "x",
      parameterSchema: { type: "object", properties: {} },
    };
    mockFindManyByIds_orgPacks.mockResolvedValue([
      {
        id: "otp-a",
        organizationId: ORG_ID,
        name: "pack_a",
        endpoints: {
          schema: "https://a/schema",
          runtime: "https://a/runtime",
        },
        authHeaders: null,
        tools: [tool],
      },
      {
        id: "otp-b",
        organizationId: ORG_ID,
        name: "pack_b",
        endpoints: {
          schema: "https://b/schema",
          runtime: "https://b/runtime",
        },
        authHeaders: null,
        tools: [tool],
      },
    ]);

    await expect(
      buildAnalyticsTools(ORG_ID, STATION_ID, "user-001")
    ).rejects.toThrow(/provided by more than one enabled toolpack/);
  });

  // -----------------------------------------------------------------------
  // Pack: view_management (#645)
  // -----------------------------------------------------------------------

  const VIEW_TOOLS = [
    "curated_view_list",
    "curated_view_get",
    "curated_view_entity_list",
    "curated_view_create",
    "curated_view_update",
    "curated_view_delete",
    "curated_view_share",
    "curated_view_attach",
    "curated_view_detach",
    "station_list",
  ];

  it("registers the view_management tools on a read-only station", async () => {
    // Curated views are control-plane config, not entity data, so a station
    // whose connectors permit no writes still gets them.
    setupStationMocks(["view_management"]);
    mockResolveStationCapabilities.mockResolvedValue([
      {
        connectorInstanceId: "ci-1",
        capabilities: { read: true, write: false },
      },
    ]);

    const tools = await buildAnalyticsTools(
      ORG_ID,
      STATION_ID,
      "user-001",
      "portal-001"
    );

    for (const name of VIEW_TOOLS) expect(tools[name]).toBeDefined();
  });

  it.each([
    [["view_management"]],
    [["rbac_management"]],
    [["rbac_management", "view_management"]],
  ])("builds member_list once for %j", async (packs) => {
    setupStationMocks(packs);

    const tools = await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");

    expect(tools.member_list).toBeDefined();
    expect(Object.keys(tools).filter((n) => n === "member_list")).toHaveLength(
      1
    );
  });

  // -----------------------------------------------------------------------
  // Pack: member_management (#847)
  // -----------------------------------------------------------------------

  const MEMBER_TOOLS = [
    "member_list",
    "member_set_roles",
    "member_invite",
    "invitation_list",
    "invitation_show",
    "invitation_revoke",
    "member_remove",
    "seat_usage",
  ];

  it("registers the member_management tools, with member_list and member_set_roles, on their own (#847)", async () => {
    setupStationMocks(["member_management"]);

    const tools = await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");

    for (const name of MEMBER_TOOLS) expect(tools[name]).toBeDefined();
    // Group tools stay rbac_management's (custom-RBAC entitlement).
    expect(tools.member_set_groups).toBeUndefined();
  });

  it.each([
    [["member_management"]],
    [["rbac_management", "member_management"]],
    [["rbac_management", "member_management", "view_management"]],
  ])(
    "builds member_list and member_set_roles once for %j (#847)",
    async (packs) => {
      setupStationMocks(packs);

      const tools = await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");

      for (const name of ["member_list", "member_set_roles"]) {
        expect(Object.keys(tools).filter((n) => n === name)).toHaveLength(1);
      }
    }
  );

  it("still builds member_set_roles for rbac_management alone (#847)", async () => {
    setupStationMocks(["rbac_management"]);

    const tools = await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");

    expect(tools.member_set_roles).toBeDefined();
    expect(tools.member_invite).toBeUndefined();
  });

  it("lists every member_management tool in BUILTIN_TOOL_NAMES (#847)", () => {
    for (const name of MEMBER_TOOLS) {
      expect(BUILTIN_TOOL_NAMES.has(name)).toBe(true);
    }
  });

  it("registers no view_management tools when the pack isn't enabled", async () => {
    setupStationMocks(["data_query"]);

    const tools = await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");

    for (const name of VIEW_TOOLS) expect(tools[name]).toBeUndefined();
  });

  // -----------------------------------------------------------------------
  // Pack: tag_management (#1071)
  // -----------------------------------------------------------------------

  const TAG_TOOLS = [
    "tag_list",
    "tag_target_list",
    "tag_create",
    "tag_update",
    "tag_delete",
    "tag_assign",
    "tag_unassign",
  ];

  it("registers the tag_management tools on a read-only station (#1071)", async () => {
    // Tags are org metadata, not entity data, so a station whose connectors
    // permit no writes still gets them, as for view_management.
    setupStationMocks(["tag_management"]);
    mockResolveStationCapabilities.mockResolvedValue([
      {
        connectorInstanceId: "ci-1",
        capabilities: { read: true, write: false },
      },
    ]);

    const tools = await buildAnalyticsTools(
      ORG_ID,
      STATION_ID,
      "user-001",
      "portal-001"
    );

    for (const name of TAG_TOOLS) expect(tools[name]).toBeDefined();
  });

  it("registers no tag_management tools when the pack isn't enabled (#1071)", async () => {
    setupStationMocks(["data_query", "view_management"]);

    const tools = await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");

    for (const name of TAG_TOOLS) expect(tools[name]).toBeUndefined();
  });

  it("lists every tag_management tool in BUILTIN_TOOL_NAMES (#1071)", () => {
    for (const name of TAG_TOOLS) {
      expect(BUILTIN_TOOL_NAMES.has(name)).toBe(true);
    }
  });

  // -----------------------------------------------------------------------
  // Pack: entity_management
  // -----------------------------------------------------------------------

  it("should not register write tools when no instances have write capability", async () => {
    setupStationMocks(["entity_management"]);
    mockResolveStationCapabilities.mockResolvedValue([
      {
        connectorInstanceId: "ci-1",
        capabilities: { read: true, write: false },
      },
    ]);

    const tools = await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");

    expect(tools.entity_record_create).toBeUndefined();
    expect(tools.connector_entity_create).toBeUndefined();
    expect(tools.connector_entity_update).toBeUndefined();
    expect(tools.column_definition_create).toBeUndefined();
    expect(tools.field_mapping_create).toBeUndefined();
    expect(tools.field_mapping_update).toBeUndefined();
  });

  it("should register the 9 write tools when any instance has write, without column_definition_* tools", async () => {
    setupStationMocks(["entity_management"]);
    mockResolveStationCapabilities.mockResolvedValue([
      {
        connectorInstanceId: "ci-1",
        capabilities: { read: true, write: true },
      },
    ]);

    const tools = await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");

    expect(tools.entity_record_create).toBeDefined();
    expect(tools.entity_record_update).toBeDefined();
    expect(tools.entity_record_delete).toBeDefined();
    expect(tools.connector_entity_create).toBeDefined();
    expect(tools.connector_entity_update).toBeDefined();
    expect(tools.connector_entity_delete).toBeDefined();
    expect(tools.field_mapping_create).toBeDefined();
    expect(tools.field_mapping_update).toBeDefined();
    expect(tools.field_mapping_delete).toBeDefined();

    // Column definitions are managed outside the portal session — these
    // tools must not be registered, even when write capability is present.
    expect(tools.column_definition_create).toBeUndefined();
    expect(tools.column_definition_update).toBeUndefined();
    expect(tools.column_definition_delete).toBeUndefined();
  });

  it("should not register entity_management tools when pack is not enabled", async () => {
    setupStationMocks(["data_query"]);

    const tools = await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");

    expect(tools.entity_record_create).toBeUndefined();
    expect(tools.field_mapping_delete).toBeUndefined();
  });

  // -----------------------------------------------------------------------
  // Cost gate wrap (#169) — the guard: EVERY built tool's execute must route
  // through the cost gate, i.e. `checkAdmission` before the call (#183). A new
  // tool-construction path that bypasses the wrap fails here.
  // -----------------------------------------------------------------------

  it("wraps every built tool's execute with the cost gate", async () => {
    setupStationMocks([
      "data_query",
      "visualize",
      "statistics",
      "regression",
      "financial",
      "web_search",
      "entity_management",
      "gis",
      "member_management",
    ]);
    mockResolveStationCapabilities.mockResolvedValue([
      {
        connectorInstanceId: "ci-1",
        capabilities: { read: true, write: true },
      },
    ]);

    // Gate every call to a deny sentinel so the original executes never run
    // (no external calls / DB side effects) — we only assert the wrap intercepts.
    const sentinel = {
      allowed: false as const,
      result: {
        error: { code: ApiCode.TOOL_USAGE_QUOTA_EXCEEDED, message: "guard" },
      },
    };
    const spy = jest
      .spyOn(CostGateService, "checkAdmission")
      .mockResolvedValue(sentinel);

    const tools = await buildAnalyticsTools(
      ORG_ID,
      STATION_ID,
      "user-001",
      "portal-001"
    );
    const names = Object.keys(tools);
    expect(names.length).toBeGreaterThan(5);

    for (const name of names) {
      const out = await (tools[name] as any).execute(
        {},
        {
          toolCallId: "t",
          messages: [],
          abortSignal: new AbortController().signal,
        }
      );
      // Wrapped → returns the gate's deny result; the real tool never ran.
      expect(out).toBe(sentinel.result);
    }

    // #726: every built tool also caps what the model reads of its result,
    // so a large inline result (contour GeoJSON) can't blow the context.
    const big = {
      rows: Array.from({ length: 100 }, () => ({ geom: "x".repeat(5_000) })),
    };
    for (const name of names) {
      const toModelOutput = (tools[name] as any).toModelOutput;
      expect(typeof toModelOutput).toBe("function");
      const out = await toModelOutput({
        toolCallId: "t",
        input: {},
        output: big,
      });
      expect(out.type).toBe("json");
      expect(out.value.rowCount).toBe(100);
    }

    // checkAdmission was invoked once per tool, tagged with the tool name.
    expect(spy).toHaveBeenCalledTimes(names.length);
    for (const name of names) {
      expect(spy).toHaveBeenCalledWith(
        expect.objectContaining({ toolName: name, organizationId: ORG_ID })
      );
    }

    spy.mockRestore();
  });

  // -----------------------------------------------------------------------
  // Input character gate (#805) — the guard: EVERY built-in tool refuses
  // U+0000 in its input before the cost gate runs, so a refused call is never
  // admitted or charged. The cost gate charges any result that resolves, so a
  // gate wired inside it would charge every refusal.
  // -----------------------------------------------------------------------

  it("#805: every built tool refuses NUL input before admission, uncharged", async () => {
    setupStationMocks([
      "data_query",
      "visualize",
      "statistics",
      "regression",
      "financial",
      "web_search",
      "entity_management",
      "gis",
      "member_management",
    ]);
    mockResolveStationCapabilities.mockResolvedValue([
      {
        connectorInstanceId: "ci-1",
        capabilities: { read: true, write: true },
      },
    ]);
    const admission = jest.spyOn(CostGateService, "checkAdmission");
    const commit = jest.spyOn(CostGateService, "commitCharge");

    const tools = await buildAnalyticsTools(
      ORG_ID,
      STATION_ID,
      "user-001",
      "portal-001"
    );
    const names = Object.keys(tools);
    expect(names.length).toBeGreaterThan(5);

    for (const name of names) {
      const out = await (tools[name] as any).execute(
        { query: "a\u0000b" },
        {
          toolCallId: "t",
          messages: [],
          abortSignal: new AbortController().signal,
        }
      );
      expect(out).toEqual({
        error: expect.objectContaining({
          code: ApiCode.TOOL_INPUT_INVALID_CHARACTERS,
          path: "query",
        }),
      });
    }
    expect(admission).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();

    admission.mockRestore();
    commit.mockRestore();
  });

  // -----------------------------------------------------------------------
  // #1038 (adversarial A): every built tool refuses a query handle the caller
  // may not read before it runs, and before admission, so a refusal is never
  // charged. Tools read a handle's rows by id with no check of their own.
  // -----------------------------------------------------------------------

  it("#1038: every built tool refuses an unreadable query handle before admission, uncharged", async () => {
    setupStationMocks([
      "data_query",
      "visualize",
      "statistics",
      "regression",
      "financial",
      "web_search",
      "entity_management",
      "gis",
    ]);
    mockResolveStationCapabilities.mockResolvedValue([
      {
        connectorInstanceId: "ci-1",
        capabilities: { read: true, write: true },
      },
    ]);
    const handle = "qh-11111111-1111-4111-8111-111111111111";
    const authorize = jest
      .spyOn(PortalSqlHandleService, "authorizeToolRead")
      .mockRejectedValue(
        new ApiError(404, ApiCode.READ_HANDLE_EXPIRED, "expired")
      );
    const admission = jest.spyOn(CostGateService, "checkAdmission");
    const commit = jest.spyOn(CostGateService, "commitCharge");

    const tools = await buildAnalyticsTools(
      ORG_ID,
      STATION_ID,
      "user-001",
      "portal-001"
    );
    const names = Object.keys(tools);
    expect(names.length).toBeGreaterThan(5);

    for (const name of names) {
      const out = await (tools[name] as any).execute(
        { queryHandle: handle },
        {
          toolCallId: "t",
          messages: [],
          abortSignal: new AbortController().signal,
        }
      );
      expect(out).toEqual({
        error: { code: ApiCode.READ_HANDLE_EXPIRED, message: "expired" },
      });
    }
    expect(authorize).toHaveBeenCalledWith(handle, {
      organizationId: ORG_ID,
      userId: "user-001",
    });
    expect(admission).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();

    authorize.mockRestore();
    admission.mockRestore();
    commit.mockRestore();
  });

  // -----------------------------------------------------------------------
  // #811: a refusal from the permission or lock gate never reaches the cost
  // gate. Each wrap replaces `execute`, so the last applied is outermost; the
  // cost gate charges any result that resolves and its admission spends a
  // rate-window slot, so it must be applied before (inside) both. The two
  // gates are spies here, made to refuse every call.
  // -----------------------------------------------------------------------

  const REFUSING_GATES = [
    { gate: "permission", code: ApiCode.PERMISSION_DENIED },
    { gate: "lock", code: ApiCode.ENTITY_LOCKED_BY_JOB },
  ] as const;

  it.each(REFUSING_GATES)(
    "#811: a $gate refusal is never admitted or charged",
    async ({ gate, code }) => {
      setupStationMocks([
        "data_query",
        "visualize",
        "statistics",
        "regression",
        "financial",
        "web_search",
        "entity_management",
        "gis",
      ]);
      mockResolveStationCapabilities.mockResolvedValue([
        {
          connectorInstanceId: "ci-1",
          capabilities: { read: true, write: true },
        },
      ]);
      const { wrapWithPermissionGate } =
        await import("../../services/permission-gate.service.js");
      const spy = (gate === "permission"
        ? wrapWithPermissionGate
        : mockWrapWithLockGate) as unknown as jest.Mock;
      spy.mockImplementationOnce((tools: unknown) => {
        for (const tool of Object.values(
          tools as Record<string, { execute?: unknown }>
        )) {
          if (tool.execute) {
            tool.execute = async () => ({ error: { code, message: "no" } });
          }
        }
      });
      const admission = jest.spyOn(CostGateService, "checkAdmission");
      const commit = jest.spyOn(CostGateService, "commitCharge");
      try {
        const tools = await buildAnalyticsTools(
          ORG_ID,
          STATION_ID,
          "user-001",
          "portal-001"
        );
        const names = Object.keys(tools);
        // A metered tool is among them, so a charge was possible.
        expect(names).toContain("web_search");

        for (const name of names) {
          const out = await (tools[name] as any).execute(
            { query: "q" },
            {
              toolCallId: "t",
              messages: [],
              abortSignal: new AbortController().signal,
            }
          );
          expect([name, out]).toEqual([
            name,
            { error: expect.objectContaining({ code }) },
          ]);
        }
        expect(admission).not.toHaveBeenCalled();
        expect(commit).not.toHaveBeenCalled();
      } finally {
        // A failure mid-test must not leak the spies, or an unconsumed
        // refusing implementation, into later tests.
        admission.mockRestore();
        commit.mockRestore();
        spy.mockReset();
      }
    }
  );

  it("#629: every write tool has an authorization descriptor (coverage guard)", async () => {
    const { ALL_TOOL_CAPABILITIES, TOOL_AUTHORIZATION } =
      await import("@portalai/core/registries");
    const writeTools = Object.entries(ALL_TOOL_CAPABILITIES)
      .filter(([, cap]) => cap.writes.length > 0)
      .map(([name]) => name);
    expect(writeTools.length).toBeGreaterThan(0);
    // Every data-plane write tool is covered by a descriptor so the gate
    // authorizes it — a new write tool without one fails here.
    for (const name of writeTools) {
      expect(TOOL_AUTHORIZATION[name]).toBeDefined();
    }
    // Every descriptor names a real write tool (no stale entries).
    for (const name of Object.keys(TOOL_AUTHORIZATION)) {
      expect(ALL_TOOL_CAPABILITIES[name]?.writes.length ?? 0).toBeGreaterThan(
        0
      );
    }
  });

  it("#769: every built tool goes through the lock gate, inside the permission gate", async () => {
    setupStationMocks(["entity_management", "data_query"]);
    mockResolveStationCapabilities.mockResolvedValue([
      {
        connectorInstanceId: "ci-1",
        capabilities: { read: true, write: true },
      },
    ]);
    mockWrapWithLockGate.mockClear();
    const { wrapWithPermissionGate } =
      await import("../../services/permission-gate.service.js");
    const permissionGate = wrapWithPermissionGate as unknown as jest.Mock;
    permissionGate.mockClear();
    const { TOOL_AUTHORIZATION } = await import("@portalai/core/registries");

    const tools = await buildAnalyticsTools(
      ORG_ID,
      STATION_ID,
      "user-001",
      "portal-001"
    );

    expect(mockWrapWithLockGate).toHaveBeenCalledTimes(1);
    const [gated, ctx, authFor] = mockWrapWithLockGate.mock.calls[0] as [
      Record<string, unknown>,
      { organizationId: string },
      (name: string) => unknown,
    ];
    expect(Object.keys(gated).sort()).toEqual(Object.keys(tools).sort());
    expect(ctx).toEqual({ organizationId: ORG_ID });
    expect(authFor("entity_record_update")).toBe(
      TOOL_AUTHORIZATION.entity_record_update
    );
    // Applied before the permission gate, so inside it: the permission check
    // runs before the lock check, and an unauthorized caller never learns a
    // job runs. (#811: the cost gate is applied before both, innermost.)
    expect(mockWrapWithLockGate.mock.invocationCallOrder[0]).toBeLessThan(
      permissionGate.mock.invocationCallOrder[0]
    );
  });

  // #811 trade-off guard. A `target` lock holds its scope locks (and a pooled
  // connection) for the whole call, and the cost gate sits inside it so a
  // lock refusal is never admitted. For a charged tool that would put the
  // usage commit inside the lock's transaction (billed before it commits) and
  // let an over-quota org occupy lock-admission slots. Every such tool is free
  // today, which makes both moot: a charged one fails here, so the order is
  // revisited before it ships.
  it("#811: every target-locked write tool is free", async () => {
    const { TOOL_AUTHORIZATION, ALL_TOOL_CAPABILITIES } =
      await import("@portalai/core/registries");
    const targetLocked = Object.entries(TOOL_AUTHORIZATION).filter(
      ([, auth]) => "target" in auth.lock
    );
    expect(targetLocked.length).toBeGreaterThan(0);
    for (const [name] of targetLocked) {
      expect([name, ALL_TOOL_CAPABILITIES[name]?.costHint]).toEqual([
        name,
        "free",
      ]);
    }
  });

  it("#769: every write tool declares a job lock that matches its input", async () => {
    const { TOOL_AUTHORIZATION, ALL_TOOL_CAPABILITIES } =
      await import("@portalai/core/registries");
    const { jobLockScopes } = await import("@portalai/core/models");
    for (const [name, auth] of Object.entries(TOOL_AUTHORIZATION)) {
      expect([name, auth.lock]).toEqual([name, expect.any(Object)]);
      if ("enqueues" in auth.lock) {
        // An enqueuing tool starts a job that actually locks something.
        expect(ALL_TOOL_CAPABILITIES[name]?.resultKind).toBe("progress");
        expect(
          jobLockScopes(auth.lock.enqueues, {
            connectorEntityId: "e",
            targetConnectorEntityIds: ["e"],
            sourceConnectorEntityId: "s",
          }).length
        ).toBeGreaterThan(0);
      } else {
        expect(auth.lock.itemsArg).toBe("items");
      }
    }
  });

  // #658 read-scoping guard. `resolve_identity` read raw wide tables past the
  // caller's curated views because nothing forced a decision about how a new
  // entity_records reader is scoped. Every tool whose capability declares
  // `reads: ["entity_records"]` must be classified here WITH its reason; a new
  // reader fails CI until someone decides. The permission gate (#629) only
  // authorizes writes, so read scoping is each reader's own job.
  const READ_SCOPING: Record<
    string,
    {
      scoping:
        | "view-session"
        | "view-handle"
        | "view-helper"
        | "metadata"
        | "entity-parts";
      reason: string;
    }
  > = {
    sql_query: {
      scoping: "view-session",
      reason:
        "runs in runSqlQuery against the caller's granted-view temp views",
    },
    display_entity_records: {
      scoping: "view-session",
      reason:
        "produces its handle through runSqlQuery with the caller's userId",
    },
    visualize_d3: {
      scoping: "view-handle",
      reason:
        "consumes a queryHandle re-run through runSqlQuery with its _userId",
    },
    visualize_map: {
      scoping: "view-handle",
      reason:
        "consumes a queryHandle re-run through runSqlQuery with its _userId",
    },
    hypothesis_test: {
      scoping: "view-handle",
      reason:
        "consumes a queryHandle re-run through runSqlQuery with its _userId",
    },
    regression: {
      scoping: "view-handle",
      reason:
        "consumes a queryHandle re-run through runSqlQuery with its _userId",
    },
    var_cvar: {
      scoping: "view-handle",
      reason:
        "consumes a queryHandle re-run through runSqlQuery with its _userId",
    },
    resolve_identity: {
      scoping: "view-helper",
      reason: "queryViewRowsByColumn over resolveGrantedViewColumns (#658)",
    },
    station_context: {
      scoping: "metadata",
      reason:
        "schema only, view-scoped (#599 entities, #648/#651 entity groups)",
    },
    transform_entity_records: {
      scoping: "entity-parts",
      reason:
        "TOOL_AUTHORIZATION mode parts: read and write on every entity it scans (#829)",
    },
    bulk_geocode_records: {
      scoping: "entity-parts",
      reason:
        "TOOL_AUTHORIZATION mode parts: read and write on every entity it scans (#829)",
    },
  };

  it("#658: every entity_records reader has a read-scoping classification (coverage guard)", async () => {
    const { ALL_TOOL_CAPABILITIES } = await import("@portalai/core/registries");
    const readers = Object.entries(ALL_TOOL_CAPABILITIES)
      .filter(([, cap]) => cap.reads.includes("entity_records"))
      .map(([name]) => name);
    expect(readers.length).toBeGreaterThan(0);
    const unclassified = readers.filter((name) => !READ_SCOPING[name]);
    expect(unclassified).toEqual([]);
  });

  it("#658: the read-scoping table has no stale entries, and entity-parts rows really are gated on their entities", async () => {
    const { ALL_TOOL_CAPABILITIES, TOOL_AUTHORIZATION } =
      await import("@portalai/core/registries");
    for (const [name, { scoping }] of Object.entries(READ_SCOPING)) {
      expect(
        ALL_TOOL_CAPABILITIES[name]?.reads.includes("entity_records") ?? false
      ).toBe(true);
      if (scoping === "entity-parts") {
        expect(TOOL_AUTHORIZATION[name]?.mode).toBe("parts");
        expect(TOOL_AUTHORIZATION[name]?.objectPaths?.length).toBeGreaterThan(
          0
        );
      }
    }
  });

  it("does not warn about a missing capability for the real built-in tool set (#184)", async () => {
    setupStationMocks([
      "data_query",
      "statistics",
      "regression",
      "financial",
      "web_search",
      "entity_management",
    ]);
    mockResolveStationCapabilities.mockResolvedValue([
      {
        connectorInstanceId: "ci-1",
        capabilities: { read: true, write: true },
      },
    ]);

    await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001", "portal-001");

    // Every built-in resolves its costHint from the registry, so the #184
    // capability-missing warn must never fire for the real tool set — a live
    // no-leak assertion (an app-paid tool silently defaulting to free would
    // trip this).
    expect(mockLoggerWarn).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining("no capability entry")
    );
  });

  it("commits the charge in the wrap when a sync tool succeeds (#183)", async () => {
    setupStationMocks(["web_search"]);
    mockTavilySearch.mockResolvedValue({ answer: "a", results: [] });
    const admitSpy = jest
      .spyOn(CostGateService, "checkAdmission")
      .mockResolvedValue({
        allowed: true,
        charge: {
          organizationId: ORG_ID,
          costClass: "metered",
          units: 1,
          actor: { userId: "user-001" },
          toolName: "web_search",
          toolCallId: "call_test_1",
          stationId: STATION_ID,
          portalId: null,
        },
      });
    const commitSpy = jest
      .spyOn(CostGateService, "commitCharge")
      .mockResolvedValue();

    const tools = await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");
    await (tools.web_search as any).execute(
      { query: "x" },
      {
        toolCallId: "t",
        messages: [],
        abortSignal: new AbortController().signal,
      }
    );

    expect(commitSpy).toHaveBeenCalledTimes(1);
    admitSpy.mockRestore();
    commitSpy.mockRestore();
  });

  it("does NOT commit in the wrap for the async-job tool — it defers to the processor (#183)", async () => {
    setupStationMocks([
      "data_query",
      "statistics",
      "regression",
      "financial",
      "web_search",
      "entity_management",
    ]);
    mockResolveStationCapabilities.mockResolvedValue([
      {
        connectorInstanceId: "ci-1",
        capabilities: { read: true, write: true },
      },
    ]);
    const admitSpy = jest
      .spyOn(CostGateService, "checkAdmission")
      .mockResolvedValue({
        allowed: true,
        charge: {
          organizationId: ORG_ID,
          costClass: "expensive",
          units: 1,
          actor: { userId: "user-001" },
          toolName: "cluster",
          toolCallId: "call_test_2",
          stationId: STATION_ID,
          portalId: null,
        },
      });
    const commitSpy = jest
      .spyOn(CostGateService, "commitCharge")
      .mockResolvedValue();

    const tools = await buildAnalyticsTools(
      ORG_ID,
      STATION_ID,
      "user-001",
      "portal-001"
    );
    // transform_entity_records has resultKind "progress" → deferChargeToJob.
    // Whatever it does internally (validation/enqueue), the wrap must NOT
    // commit — the bulk-transform processor charges on job success.
    try {
      await (tools.transform_entity_records as any).execute(
        {},
        {
          toolCallId: "t",
          messages: [],
          abortSignal: new AbortController().signal,
        }
      );
    } catch {
      /* enqueue/validation path irrelevant to the defer assertion */
    }
    expect(commitSpy).not.toHaveBeenCalled();
    admitSpy.mockRestore();
    commitSpy.mockRestore();
  });

  it("tags built-in tools application-paid and custom tools organization-paid", async () => {
    setupStationMocks(["web_search"]); // web_search is a metered built-in
    mockFindByStationId_tools.mockResolvedValue([
      ...makeToolpackRows(["web_search"]),
      {
        id: "stp-custom",
        stationId: STATION_ID,
        builtinSlug: null,
        organizationToolpackId: "otp-1",
        created: Date.now(),
        createdBy: "user-001",
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      },
    ]);
    mockFindManyByIds_orgPacks.mockResolvedValue([
      {
        id: "otp-1",
        organizationId: ORG_ID,
        name: "intel",
        endpoints: {
          schema: "https://example.com/schema",
          runtime: "https://example.com/runtime",
        },
        authHeaders: null,
        tools: [
          {
            name: "lookup_company",
            description: "x",
            parameterSchema: { type: "object", properties: {} },
            capability: { costHint: "metered" },
          },
        ],
      },
    ]);

    // Deny so the real tools never run; we only assert the metadata the wrap
    // passes to the gate (bearer/costHint).
    const spy = jest
      .spyOn(CostGateService, "checkAdmission")
      .mockResolvedValue({
        allowed: false,
        result: {
          error: { code: ApiCode.TOOL_USAGE_QUOTA_EXCEEDED, message: "x" },
        },
      });

    const tools = await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");
    await (tools.web_search as any).execute({}, {});
    await (tools.lookup_company as any).execute({}, {});

    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        toolName: "web_search",
        costBearer: "application",
        costHint: "metered",
      })
    );
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        toolName: "lookup_company",
        costBearer: "organization",
      })
    );
    spy.mockRestore();
  });

  it("annotates a metered custom tool's description with an org-cost advisory (not free ones)", async () => {
    setupStationMocks(["data_query"]);
    mockFindByStationId_tools.mockResolvedValue([
      ...makeToolpackRows(["data_query"]),
      {
        id: "stp-c",
        stationId: STATION_ID,
        builtinSlug: null,
        organizationToolpackId: "otp-1",
        created: Date.now(),
        createdBy: "user-001",
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      },
    ]);
    mockFindManyByIds_orgPacks.mockResolvedValue([
      {
        id: "otp-1",
        organizationId: ORG_ID,
        name: "intel",
        endpoints: {
          schema: "https://example.com/schema",
          runtime: "https://example.com/runtime",
        },
        authHeaders: null,
        tools: [
          {
            name: "costly_hook",
            description: "Look up a company.",
            parameterSchema: { type: "object", properties: {} },
            capability: { costHint: "metered" },
          },
          {
            name: "free_hook",
            description: "Cheap lookup.",
            parameterSchema: { type: "object", properties: {} },
          },
        ],
      },
    ]);

    const tools = await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");
    expect((tools.costly_hook as any).description).toMatch(
      /organization-provided tool and may be costly/i
    );
    expect((tools.free_hook as any).description).not.toMatch(/costly/i);
  });
});

// ---------------------------------------------------------------------------
// Registry consistency (#115) — guards against descriptor / name-set drift.
//
// Two sources must agree with what `buildAnalyticsTools` actually registers:
//   1. `BUILTIN_TOOL_NAMES` (the webhook name-collision guard).
//   2. The built-in toolpack descriptor registry (`BUILTIN_TOOLPACKS`),
//      which feeds `GET /api/toolpacks` and the web metadata modal.
// `current_time` / `station_context` are always-attached system tools that
// intentionally belong to no pack, so the descriptor check allowlists them.
// ---------------------------------------------------------------------------

describe("built-in tool registry consistency (#115)", () => {
  // #1050: platform_help moved into the `help` pack, so it has a
  // descriptor now and isn't a system tool.
  // #1350: period_lookup is a system tool beside current_time.
  // #1370: function_lookup is a system tool built as sql_query's companion.
  const SYSTEM_TOOLS = new Set([
    "current_time",
    "period_lookup",
    "station_context",
    "function_lookup",
  ]);
  const descriptorNames = new Set(
    BUILTIN_TOOLPACKS.flatMap((p) => p.tools.map((t) => t.name))
  );

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("every registered built-in tool is in BUILTIN_TOOL_NAMES and (non-system) has a pack descriptor", async () => {
    // Enable every pack, grant write capability, and pass a portalId so the
    // job-enqueuing tools register too — the widest possible built-in surface.
    setupStationMocks([
      "data_query",
      "statistics",
      "regression",
      "financial",
      "web_search",
      "entity_management",
      "member_management",
    ]);
    mockResolveStationCapabilities.mockResolvedValue([
      {
        connectorInstanceId: "ci-1",
        capabilities: { read: true, write: true },
      },
    ]);

    const tools = await buildAnalyticsTools(
      ORG_ID,
      STATION_ID,
      "user-001",
      "portal-001"
    );

    // No custom packs are enabled here, so every registered tool is built-in.
    for (const name of Object.keys(tools)) {
      expect(BUILTIN_TOOL_NAMES.has(name)).toBe(true);
      if (!SYSTEM_TOOLS.has(name)) {
        expect(descriptorNames.has(name)).toBe(true);
      }
    }

    // Sanity: the tools that previously drifted are present.
    expect(tools.display_entity_records).toBeDefined();
    expect(tools.transform_entity_records).toBeDefined();
  });

  it("BUILTIN_TOOL_NAMES equals the descriptor tool set plus the system tools", () => {
    const expected = new Set([...descriptorNames, ...SYSTEM_TOOLS]);
    expect(new Set(BUILTIN_TOOL_NAMES)).toEqual(expected);
  });
});

// ---------------------------------------------------------------------------
// Agent prompt prefix budget (#1232)
// ---------------------------------------------------------------------------
// Every turn sends the tool definitions and the system prompt as a prefix the
// provider caches. These budgets stop it growing back one tool at a time.
// Sizes are characters (see agent-prefix.budgets.ts); `npm run
// measure:agent-prefix` reports the same parts in tokens through the dump.

describe("agent prompt prefix budget (#1232)", () => {
  /** A tool's size as the provider receives it: description + JSON schema. */
  const toolChars = (t: { description?: string; inputSchema: unknown }) =>
    (t.description ?? "").length +
    JSON.stringify(asSchema(t.inputSchema as never).jsonSchema).length;

  /** The widest built-in surface: every pack, writes allowed, a portal,
   *  geocoding configured, and resolve_identity (registered only when the
   *  caller can see an entity group; built directly here). */
  async function widestBuiltinTools() {
    setupStationMocks(ALL_BUILTIN_PACKS);
    mockResolveStationCapabilities.mockResolvedValue([
      {
        connectorInstanceId: "ci-1",
        capabilities: { read: true, write: true },
      },
    ]);
    const env = mockedEnvironment as Record<string, unknown>;
    const previousKey = env.GEOCODING_API_KEY;
    env.GEOCODING_API_KEY = "test-geocoding-key";
    try {
      const tools = await buildAnalyticsTools(
        ORG_ID,
        STATION_ID,
        "user-001",
        "portal-001"
      );
      tools.resolve_identity ??= new ResolveIdentityTool().build(
        STATION_ID,
        ORG_ID,
        "user-001",
        PLAYGROUND_FIXTURE.entityGroups
      );
      return tools as Record<
        string,
        { description?: string; inputSchema: unknown }
      >;
    } finally {
      env.GEOCODING_API_KEY = previousKey;
    }
  }

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("budgets every tool in the widest built-in surface", async () => {
    const tools = await widestBuiltinTools();
    const unbudgeted = Object.keys(tools).filter(
      (name) => TOOL_CHAR_BUDGETS[name] === undefined
    );
    expect(unbudgeted).toEqual([]);
  });

  it("budgets no tool that isn't registered", async () => {
    const tools = await widestBuiltinTools();
    const stale = Object.keys(TOOL_CHAR_BUDGETS).filter(
      (name) => tools[name] === undefined
    );
    expect(stale).toEqual([]);
  });

  it("keeps each tool's definition within its budget", async () => {
    const tools = await widestBuiltinTools();
    const over = Object.entries(tools)
      .map(([name, t]) => ({
        name,
        size: toolChars(t),
        budget: TOOL_CHAR_BUDGETS[name],
      }))
      .filter((t) => t.budget !== undefined && t.size > t.budget)
      .map((t) => `${t.name}: ${t.size} chars, budget ${t.budget}`);
    expect(over).toEqual([]);
  });

  it("keeps both system prompt parts within their budgets", () => {
    const { stable, variable } = buildSystemPrompt(PLAYGROUND_FIXTURE);
    const over = (
      [
        ["stable", stable.length],
        ["variable", variable.length],
      ] as const
    )
      .filter(([part, size]) => size > PROMPT_CHAR_BUDGETS[part])
      .map(
        ([part, size]) =>
          `${part}: ${size} chars, budget ${PROMPT_CHAR_BUDGETS[part]}`
      );
    expect(over).toEqual([]);
  });

  // #1232 (D3): one home per rule. Each rule below used to be said in the
  // system prompt and in a tool's description; it now lives only in the
  // tool's description or input schema, which the model reads with the tool.
  const ONE_HOME: { tool: string; kept: string; removed: string }[] = [
    {
      tool: "visualize_d3",
      kept: "choose colours",
      removed: "Same result-size handling as `sql_query`",
    },
    {
      tool: "visualize_map",
      kept: "Colour features with `colorBy`",
      removed: "Don't ask for map colours either",
    },
    {
      tool: "visualize_map",
      kept: "per-kind default",
      removed: "importance-ranked",
    },
    {
      tool: "display_entity_records",
      kept: "from `matchedCount` when `truncated`",
      removed: "Showing all 10,254 asteroids",
    },
    {
      tool: "resolve_identity",
      kept: "truncated: true",
      removed: "`truncated: true` means more records exist",
    },
    {
      tool: "sql_query",
      kept: "Use aggregations",
      removed: "Use aggregations (COUNT, AVG, MAX, SUM)",
    },
    {
      tool: "visualize_map",
      kept: "do not add a LIMIT",
      removed: "Large results tile automatically",
    },
    {
      tool: "transform_entity_records",
      kept: "never re-run the whole job",
      removed: "To retry failed records from a bulk transform",
    },
    {
      // Code review: the read-first rule needs the set's source.
      tool: "group_set_members",
      kept: "whose `groupIds` include this group",
      removed: "`roleSlugs`/`groupIds` come from `member_list`",
    },
    {
      tool: "member_set_roles",
      kept: "Read the current set first",
      removed: "**Setting roles replaces them.**",
    },
    {
      tool: "member_set_groups",
      kept: "Read the current set first",
      removed: "Assignments are **set-semantics**",
    },
    {
      tool: "group_set_members",
      kept: "Read the current set first",
      removed: "Assignments are **set-semantics**",
    },
    {
      tool: "member_invite",
      kept: "show it with invitation_show instead",
      removed: "On `INVITATION_ALREADY_PENDING`",
    },
    {
      tool: "curated_view_attach",
      kept: "in the same turn",
      removed: "can be queried in the same turn",
    },
    {
      tool: "curated_view_attach",
      kept: "from station_list",
      removed: "find its id with `station_list`",
    },
    {
      tool: "curated_view_delete",
      kept: "counts what was removed",
      removed: "Deleting a view detaches it",
    },
    {
      tool: "tag_assign",
      kept: "Objects of different types can go in one call",
      removed: "Objects of different types can go in one call",
    },
    {
      tool: "tag_assign",
      kept: "already_assigned",
      removed: "Each pair in the result has a status",
    },
    {
      tool: "tag_delete",
      kept: "removes it from every object",
      removed: "Deleting a tag removes it",
    },
    {
      tool: "transform_entity_records",
      kept: "retry-failed-only",
      removed: "sourceFilter.whereSqlFragment",
    },
    {
      tool: "platform_help",
      kept: "`keywords`",
      removed: "your reading of it as `keywords`",
    },
    {
      tool: "connector_entity_update",
      kept: "Needs write permission on the entity",
      removed: "renaming it needs only the entity's",
    },
    {
      tool: "entity_record_update",
      kept: "whoever created the record",
      removed: "Creating or deleting an entity also needs write permission",
    },
  ];

  it("states each moved rule in its tool, and not in the system prompt", async () => {
    const tools = await widestBuiltinTools();
    const { stable, variable } = buildSystemPrompt(PLAYGROUND_FIXTURE);
    const prompt = `${stable}\n${variable}`;
    const misplaced = ONE_HOME.flatMap(({ tool, kept, removed }) => {
      const t = tools[tool];
      const text = t
        ? (t.description ?? "") +
          JSON.stringify(asSchema(t.inputSchema as never).jsonSchema)
        : "";
      return [
        ...(text.includes(kept) ? [] : [`${tool} lacks "${kept}"`]),
        ...(prompt.includes(removed) ? [`prompt still says "${removed}"`] : []),
      ];
    });
    expect(misplaced).toEqual([]);
  });

  // Code review: the block-placement rule holds for every block, so it
  // lives once, in the prompt's Response Style, and in no tool.
  it("leaves the block-placement rule to the system prompt", async () => {
    const tools = await widestBuiltinTools();
    const restating = Object.entries(tools)
      .filter(([, t]) => /\('below', 'above'/.test(t.description ?? ""))
      .map(([name]) => name);
    expect(restating).toEqual([]);
  });

  // #1232 smoke walk: the agent built `c_enum` from a column definition's key
  // and its query failed. A column's SQL name is only read from a tool's
  // output (`wideColumnName`, `wide_column_name`), so no tool or prompt text
  // may show a pattern for building one.
  it("gives the agent no pattern for building a column name", async () => {
    const tools = await widestBuiltinTools();
    const { stable, variable } = buildSystemPrompt(PLAYGROUND_FIXTURE);
    const texts: [string, string][] = [
      ...Object.entries(tools).map(
        ([name, t]) =>
          [
            name,
            (t.description ?? "") +
              JSON.stringify(asSchema(t.inputSchema as never).jsonSchema),
          ] as [string, string]
      ),
      ["system prompt", `${stable}\n${variable}`],
    ];
    const teaching = texts
      .filter(([, text]) => /c_</.test(text))
      .map(([name]) => name);
    expect(teaching).toEqual([]);
    expect(stable).toContain("Name a column only as a tool gave it to you");
  });

  // #1232 sweep: a field that names an entity's column says which name it
  // takes, so the agent never has to pick between a column's keys (a column
  // definition's `key`, a mapping's `normalizedKey`, its SQL
  // `wideColumnName`) or build one. Tools that address an entity or a view
  // are checked; the compute and map tools name keys of their own SQL
  // result rows, and an `…Id` field is an id, not a name.
  it("says which tool-given name every entity column input takes", async () => {
    const tools = await widestBuiltinTools();
    const NAMES = /normalizedKey|wideColumnName|wide_column_name/;
    const unnamed: string[] = [];
    const walk = (tool: string, path: string, node: unknown): void => {
      if (!node || typeof node !== "object") return;
      const n = node as Record<string, unknown>;
      const props = n.properties as Record<string, unknown> | undefined;
      for (const [key, child] of Object.entries(props ?? {})) {
        const c = child as Record<string, unknown>;
        const isColumnInput =
          (/column/i.test(key) && !/Id$/.test(key)) ||
          (key === "data" && tool.startsWith("entity_record_"));
        if (isColumnInput && !NAMES.test(String(c.description ?? ""))) {
          unnamed.push(`${tool}: ${path}${key}`);
        }
        walk(tool, `${path}${key}.`, child);
      }
      for (const k of ["items", "anyOf", "oneOf", "allOf"]) {
        const v = n[k];
        if (Array.isArray(v)) v.forEach((x) => walk(tool, path, x));
        else if (v) walk(tool, path, v);
      }
    };
    const checked: string[] = [];
    for (const [name, t] of Object.entries(tools)) {
      const schema = asSchema(t.inputSchema as never).jsonSchema;
      if (
        !/"(\w*[cC]onnectorEntityIds?|curatedViewId)"/.test(
          JSON.stringify(schema)
        )
      ) {
        continue;
      }
      checked.push(name);
      walk(name, "", schema);
    }
    expect(unnamed).toEqual([]);
    // The tools the sweep fixed stay in the check's reach.
    expect(checked).toEqual(
      expect.arrayContaining([
        "bulk_geocode_records",
        "curated_view_create",
        "curated_view_update",
        "entity_record_create",
        "entity_record_update",
        "transform_entity_records",
      ])
    );
  });

  it("writes the prefix to AGENT_PREFIX_DUMP only when it is set", async () => {
    const tools = await widestBuiltinTools();
    const dump = process.env.AGENT_PREFIX_DUMP;
    if (!dump) {
      // Nothing to assert on disk beyond "no path, no write".
      expect(dump).toBeUndefined();
      return;
    }
    writeFileSync(
      dump,
      JSON.stringify(
        {
          tools: Object.entries(tools).map(([name, t]) => ({
            name,
            description: t.description ?? "",
            input_schema: asSchema(t.inputSchema as never).jsonSchema,
          })),
          system: buildSystemPrompt(PLAYGROUND_FIXTURE),
        },
        null,
        2
      )
    );
  });
});

// ---------------------------------------------------------------------------
// callWebhook
// ---------------------------------------------------------------------------

describe("callWebhook()", () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  /** Helper: build a fetch-like response with text/headers shape. */
  function fetchResp(
    body: unknown,
    opts?: { ok?: boolean; status?: number; statusText?: string }
  ) {
    const text = typeof body === "string" ? body : JSON.stringify(body);
    return {
      ok: opts?.ok ?? true,
      status: opts?.status ?? 200,
      statusText: opts?.statusText ?? "OK",
      headers: new Map([["content-length", String(text.length)]]),
      text: async () => text,
      body: undefined,
    };
  }

  it("should POST to URL with headers and return parsed JSON", async () => {
    const responseData = { status: "ok", count: 42 };
    mockFetch.mockResolvedValue(fetchResp(responseData));

    const result = await callWebhook(
      {
        type: "webhook",
        url: "https://api.example.com/hook",
        headers: { Authorization: "Bearer token123" },
      },
      { input: "data" }
    );

    expect(result).toEqual(responseData);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    const [url, options] = mockFetch.mock.calls[0];
    expect(url).toBe("https://api.example.com/hook");
    expect(options!.method).toBe("POST");
    expect(options!.headers["Authorization"]).toBe("Bearer token123");
    expect(options!.headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(options!.body)).toEqual({ input: "data" });
    expect(options!.signal).toBeDefined(); // AbortController signal
  });

  it("should throw on non-OK response", async () => {
    mockFetch.mockResolvedValue(
      fetchResp("", {
        ok: false,
        status: 500,
        statusText: "Internal Server Error",
      })
    );

    await expect(
      callWebhook({ type: "webhook", url: "https://api.example.com/hook" }, {})
    ).rejects.toThrow("Webhook returned 500: Internal Server Error");
  });

  it("should enforce timeout via AbortController", async () => {
    // Simulate a timeout by having fetch reject with an abort error
    mockFetch.mockImplementation(async (_url, opts) => {
      // Check that an abort signal is provided
      expect(opts!.signal).toBeDefined();
      return fetchResp({});
    });

    await callWebhook(
      { type: "webhook", url: "https://api.example.com/hook" },
      {}
    );

    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  // ── Phase 6: HMAC signing + runtime size cap ────────────────────

  // Case 154
  it("signs the runtime POST body when given a signing secret", async () => {
    mockFetch.mockResolvedValue(fetchResp({ result: "ok" }));
    const secret = "whsec_test154";
    const input = { tool: "echo", message: "hi" };

    await callWebhook(
      {
        type: "webhook",
        url: "https://api.example.com/runtime",
        signingSecret: secret,
      },
      input
    );

    const [, options] = mockFetch.mock.calls[0];
    const headers = options!.headers as Record<string, string>;
    expect(headers["X-Portalai-Webhook-Id"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(headers["X-Portalai-Timestamp"]).toMatch(/^\d+$/);
    expect(headers["X-Portalai-Signature"]).toMatch(/^v1=[0-9a-f]{64}$/);

    // Recompute the signature against the captured body bytes —
    // signature must bind the exact JSON string that was sent.
    const body = options!.body as string;
    expect(JSON.parse(body)).toEqual(input);

    const ts = headers["X-Portalai-Timestamp"];
    const id = headers["X-Portalai-Webhook-Id"];
    const sig = headers["X-Portalai-Signature"]!.replace(/^v1=/, "");
    const crypto = await import("crypto");
    const expected = crypto
      .createHmac("sha256", secret)
      .update(`${ts}.${id}.${body}`)
      .digest("hex");
    expect(sig).toBe(expected);
  });

  // Case 155
  it("aborts when runtime response exceeds TOOLPACK_RUNTIME_MAX_RESPONSE_BYTES", async () => {
    // Build a 1.5 MB response — default cap is 1 MB.
    const huge = "x".repeat(1_500_000);
    mockFetch.mockResolvedValue(fetchResp(huge));

    await expect(
      callWebhook({ type: "webhook", url: "https://api.example.com/hook" }, {})
    ).rejects.toThrow(/exceeds.*bytes/i);
  });
});

// ---------------------------------------------------------------------------
// Tier toolpack entitlements (#214) — availability is a projection of the
// org's tier row; the builder is the single enforcement point.
// ---------------------------------------------------------------------------

describe("callWebhook() outbound guard (#931)", () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  it("refuses a redirect with TOOLPACK_REDIRECT_REFUSED", async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      status: 303,
      statusText: "See Other",
      headers: new Map([["location", "http://169.254.169.254/latest/"]]),
      text: async () => "",
    });
    const err = await callWebhook(
      { type: "webhook", url: "https://api.example.com/hook" },
      {}
    ).catch((e: unknown) => e);
    expect(err).toMatchObject({
      code: "TOOLPACK_REDIRECT_REFUSED",
      details: { url: "https://api.example.com/hook", status: 303 },
    });
    expect((err as Error).message).not.toContain("169.254");
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0][1]!.redirect).toBe("manual");
  });

  it("maps a connect-time refusal to TOOLPACK_URL_PRIVATE_HOST", async () => {
    const { OutboundFetchBlockedError } =
      await import("../../utils/guarded-fetch.util.js");
    mockFetch.mockRejectedValue(
      new TypeError("fetch failed", {
        cause: new OutboundFetchBlockedError(
          "private-address",
          "https://api.example.com/hook"
        ),
      })
    );
    await expect(
      callWebhook({ type: "webhook", url: "https://api.example.com/hook" }, {})
    ).rejects.toMatchObject({ code: "TOOLPACK_URL_PRIVATE_HOST" });
  });
});

describe("buildAnalyticsTools() tier entitlements (#214)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFetch.mockReset();
  });

  const CUSTOM_STATION_ROW = {
    id: "stp-custom",
    stationId: STATION_ID,
    builtinSlug: null,
    organizationToolpackId: "otp-1",
    created: Date.now(),
    createdBy: "user-001",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
  };

  const CUSTOM_PACK = {
    id: "otp-1",
    organizationId: ORG_ID,
    name: "customer_intel",
    endpoints: {
      schema: "https://example.com/schema",
      runtime: "https://example.com/runtime",
    },
    authHeaders: null,
    tools: [
      {
        name: "lookup_company",
        description: "Look up a company.",
        parameterSchema: { type: "object", properties: {} },
      },
    ],
  };

  // ── case 6: per-pack subtraction ────────────────────────────────────

  it("excludes exactly the packs the allowlist omits", async () => {
    setupStationMocks(["data_query", "web_search"]);
    mockResolveTier.mockResolvedValue(
      makePolicy({ builtinToolpacks: ["data_query"], customToolpacks: true })
    );

    const tools = await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");

    expect(tools.web_search).toBeUndefined();
    expect(tools.sql_query).toBeDefined();
    expect(tools.display_entity_records).toBeDefined();
  });

  // ── case 7: custom boolean, non-destructive ─────────────────────────

  it("customToolpacks: false skips the custom loop entirely — reads only, nothing built", async () => {
    setupStationMocks(["data_query"]);
    mockFindByStationId_tools.mockResolvedValue([
      ...makeToolpackRows(["data_query"]),
      CUSTOM_STATION_ROW,
    ]);
    mockFindManyByIds_orgPacks.mockResolvedValue([CUSTOM_PACK]);
    mockResolveTier.mockResolvedValue(
      makePolicy({
        builtinToolpacks: ALL_PACK_SLUGS,
        customToolpacks: false,
      })
    );

    const tools = await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");

    expect(tools.lookup_company).toBeUndefined();
    // The pack rows were never even fetched — the boolean short-circuits
    // before the org-toolpacks read; no write path exists at all.
    expect(mockFindManyByIds_orgPacks).not.toHaveBeenCalled();
    expect(tools.sql_query).toBeDefined();
  });

  it("customToolpacks: true builds the same attached pack (upgrade round-trip)", async () => {
    setupStationMocks(["data_query"]);
    mockFindByStationId_tools.mockResolvedValue([
      ...makeToolpackRows(["data_query"]),
      CUSTOM_STATION_ROW,
    ]);
    mockFindManyByIds_orgPacks.mockResolvedValue([CUSTOM_PACK]);

    const tools = await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");

    expect(tools.lookup_company).toBeDefined();
  });

  // ── case 8: unknown allowlist slug ──────────────────────────────────

  it("ignores allowlist slugs unknown to the registry, with a warn", async () => {
    setupStationMocks(["data_query"]);
    mockResolveTier.mockResolvedValue(
      makePolicy({
        builtinToolpacks: ["data_query", "future_pack"],
        customToolpacks: true,
      })
    );

    const tools = await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");

    expect(tools.sql_query).toBeDefined();
    expect(mockLoggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({ slugs: ["future_pack"] }),
      expect.stringMatching(/unknown/i)
    );
  });

  // ── case 9: fully-filtered station ──────────────────────────────────

  it("a station whose every configured pack is unentitled builds system tools only — no throw", async () => {
    setupStationMocks(ALL_PACK_SLUGS);
    mockResolveTier.mockResolvedValue(
      makePolicy({ builtinToolpacks: [], customToolpacks: true })
    );

    const tools = await buildAnalyticsTools(ORG_ID, STATION_ID, "user-001");

    expect(Object.keys(tools).sort()).toEqual(
      ["current_time", "period_lookup", "station_context"].sort()
    );
  });

  // ── cases 10–11: the #184-sibling guard ─────────────────────────────

  it("GUARD (restrictive): an empty entitlement set builds nothing but system tools, custom pack attached or not", async () => {
    setupStationMocks(ALL_PACK_SLUGS);
    mockFindByStationId_tools.mockResolvedValue([
      ...makeToolpackRows(ALL_PACK_SLUGS),
      CUSTOM_STATION_ROW,
    ]);
    mockFindManyByIds_orgPacks.mockResolvedValue([CUSTOM_PACK]);
    mockResolveStationCapabilities.mockResolvedValue([
      {
        connectorInstanceId: "ci-1",
        capabilities: { read: true, write: true },
      },
    ]);
    mockResolveTier.mockResolvedValue(
      makePolicy({ builtinToolpacks: [], customToolpacks: false })
    );

    const tools = await buildAnalyticsTools(
      ORG_ID,
      STATION_ID,
      "user-001",
      "portal-001"
    );

    // Enumeration by construction: any new tool-construction path that
    // bypasses the entitlement filter surfaces as an unexpected key here.
    // Both are system tools, never entitlement-gated by design. (#1050:
    // platform_help is the help pack's; an empty allowlist can't arise for
    // it in practice, since TierService unions it into every policy.)
    expect(Object.keys(tools).sort()).toEqual(
      ["current_time", "period_lookup", "station_context"].sort()
    );
  });

  it("GUARD (permissive): a full entitlement set builds every pack's tools (per-pack representatives present)", async () => {
    setupStationMocks(ALL_PACK_SLUGS);
    mockFindByStationId_tools.mockResolvedValue([
      ...makeToolpackRows(ALL_PACK_SLUGS),
      CUSTOM_STATION_ROW,
    ]);
    mockFindManyByIds_orgPacks.mockResolvedValue([CUSTOM_PACK]);
    mockResolveStationCapabilities.mockResolvedValue([
      {
        connectorInstanceId: "ci-1",
        capabilities: { read: true, write: true },
      },
    ]);

    const tools = await buildAnalyticsTools(
      ORG_ID,
      STATION_ID,
      "user-001",
      "portal-001"
    );
    const names = new Set(Object.keys(tools));

    // Every registry pack contributes at least one declared tool (the
    // per-pack representative), so a filter bug that drops a pack under
    // the permissive tier fails here.
    for (const pack of BUILTIN_TOOLPACKS) {
      const represented = pack.tools.some((t) => names.has(t.name));
      expect(`${pack.slug}:${represented}`).toBe(`${pack.slug}:true`);
    }
    expect(names.has("lookup_company")).toBe(true);
    expect(names.has("current_time")).toBe(true);
  });
});
