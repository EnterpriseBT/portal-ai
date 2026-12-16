import { describe, it, expect, jest, beforeEach } from "@jest/globals";

// ---------------------------------------------------------------------------
// Mocks — must be declared before dynamic import
// ---------------------------------------------------------------------------

const mockFindByStationId =
  jest.fn<(...args: unknown[]) => Promise<unknown[]>>();
const mockConnInstanceFindById =
  jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockConnDefFindById = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockConnEntityFindById =
  jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockConnEntityFindByInstanceId =
  jest.fn<(...args: unknown[]) => Promise<unknown[]>>();

jest.unstable_mockModule(
  "../../db/repositories/station-instances.repository.js",
  () => ({
    stationInstancesRepo: { findByStationId: mockFindByStationId },
  })
);

jest.unstable_mockModule(
  "../../db/repositories/connector-instances.repository.js",
  () => ({
    connectorInstancesRepo: { findById: mockConnInstanceFindById },
  })
);

jest.unstable_mockModule(
  "../../db/repositories/connector-definitions.repository.js",
  () => ({
    connectorDefinitionsRepo: { findById: mockConnDefFindById },
  })
);

jest.unstable_mockModule(
  "../../db/repositories/connector-entities.repository.js",
  () => ({
    connectorEntitiesRepo: {
      findById: mockConnEntityFindById,
      findByConnectorInstanceId: mockConnEntityFindByInstanceId,
    },
  })
);

// #599: a station's data attachment is its curated views (station_views →
// curated_view → connector_entity → connector_instance), not station_instances.
const mockStationViewsFindByStationId =
  jest.fn<(...args: unknown[]) => Promise<unknown[]>>();
// #827: station reach reads the view → entity → connector chain in one query.
const mockStationViewsFindReach =
  jest.fn<(...args: unknown[]) => Promise<unknown[]>>();
const mockCuratedViewFindById =
  jest.fn<(...args: unknown[]) => Promise<unknown>>();

jest.unstable_mockModule(
  "../../db/repositories/station-views.repository.js",
  () => ({
    stationViewsRepo: {
      findByStationId: mockStationViewsFindByStationId,
      findReachByStationId: mockStationViewsFindReach,
    },
  })
);

jest.unstable_mockModule(
  "../../db/repositories/curated-views.repository.js",
  () => ({
    curatedViewsRepo: { findById: mockCuratedViewFindById },
  })
);

/**
 * Seed the station_views → curated_view → connector_entity → connector_instance
 * chain resolveStationCapabilities/resolveEntityCapabilities now derive from.
 * `links` maps a synthetic view id to its entity + instance.
 */
function seedViewChain(
  links: { entityId: string; connectorInstanceId: string }[]
): void {
  mockStationViewsFindByStationId.mockResolvedValue(
    links.map((l, i) => ({ curatedViewId: `v-${i}` }))
  );
  mockStationViewsFindReach.mockResolvedValue(
    links.map((l) => ({
      connectorEntityId: l.entityId,
      connectorInstanceId: l.connectorInstanceId,
    }))
  );
  const byView = new Map(links.map((l, i) => [`v-${i}`, l.entityId]));
  const byEntity = new Map(
    links.map((l) => [l.entityId, l.connectorInstanceId])
  );
  mockCuratedViewFindById.mockImplementation(async (id: unknown) => {
    const entityId = byView.get(String(id));
    return entityId ? { id, connectorEntityId: entityId } : null;
  });
  mockConnEntityFindById.mockImplementation(async (id: unknown) => {
    const ci = byEntity.get(String(id));
    return ci ? { id, connectorInstanceId: ci } : null;
  });
}

const {
  resolveCapabilities,
  resolveStationCapabilities,
  assertStationScope,
  resolveEntityCapabilities,
  assertWriteCapability,
  assertFlagsWithinCeiling,
} = await import("../../utils/resolve-capabilities.util.js");
const { ApiCode } = await import("../../constants/api-codes.constants.js");

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

beforeEach(() => {
  jest.clearAllMocks();
  // #824: no directly attached connectors unless a case seeds them.
  mockFindByStationId.mockResolvedValue([]);
  // #827: nor any views (scope now counts them, so a stale chain would leak).
  mockStationViewsFindByStationId.mockResolvedValue([]);
  mockStationViewsFindReach.mockResolvedValue([]);
});

// ---------------------------------------------------------------------------
// resolveCapabilities (pure function)
// ---------------------------------------------------------------------------

describe("resolveCapabilities", () => {
  it("inherits all definition capabilities when enabledCapabilityFlags is null", () => {
    const definition = {
      isActive: true,
      capabilityFlags: { read: true, write: true },
    };
    const instance = { enabledCapabilityFlags: null };

    expect(resolveCapabilities(definition, instance)).toEqual({
      read: true,
      write: true,
      push: false,
    });
  });

  it("narrows write to false when instance disables it", () => {
    const definition = {
      isActive: true,
      capabilityFlags: { read: true, write: true },
    };
    const instance = { enabledCapabilityFlags: { write: false } };

    expect(resolveCapabilities(definition, instance)).toEqual({
      read: true,
      write: false,
      push: false,
    });
  });

  it("cannot exceed definition ceiling — instance cannot enable write if definition lacks it", () => {
    const definition = {
      isActive: true,
      capabilityFlags: { read: true, write: false },
    };
    const instance = { enabledCapabilityFlags: { write: true } };

    expect(resolveCapabilities(definition, instance)).toEqual({
      read: true,
      write: false,
      push: false,
    });
  });

  it("returns read false when definition has read false", () => {
    const definition = { isActive: true, capabilityFlags: { read: false } };
    const instance = { enabledCapabilityFlags: null };

    expect(resolveCapabilities(definition, instance)).toEqual({
      read: false,
      write: false,
      push: false,
    });
  });

  it("handles definition with no flags set (all undefined)", () => {
    const definition = { isActive: true, capabilityFlags: {} };
    const instance = { enabledCapabilityFlags: null };

    expect(resolveCapabilities(definition, instance)).toEqual({
      read: false,
      write: false,
      push: false,
    });
  });

  it("allows partial overrides — only read set, write inherits", () => {
    const definition = {
      isActive: true,
      capabilityFlags: { read: true, write: true },
    };
    const instance = { enabledCapabilityFlags: { read: true } };

    expect(resolveCapabilities(definition, instance)).toEqual({
      read: true,
      write: true,
      push: false,
    });
  });

  it("instance can disable read independently of write", () => {
    const definition = {
      isActive: true,
      capabilityFlags: { read: true, write: true },
    };
    const instance = { enabledCapabilityFlags: { read: false, write: true } };

    expect(resolveCapabilities(definition, instance)).toEqual({
      read: false,
      write: true,
      push: false,
    });
  });

  it("resolves push from definition ceiling and instance override", () => {
    const definition = {
      isActive: true,
      capabilityFlags: { read: true, push: true },
    };
    const instance = { enabledCapabilityFlags: { push: true } };

    expect(resolveCapabilities(definition, instance)).toEqual({
      read: true,
      write: false,
      push: true,
    });
  });

  it("cannot enable push if definition ceiling does not support it", () => {
    const definition = {
      isActive: true,
      capabilityFlags: { read: true, push: false },
    };
    const instance = { enabledCapabilityFlags: { push: true } };

    expect(resolveCapabilities(definition, instance)).toEqual({
      read: true,
      write: false,
      push: false,
    });
  });
});

// #1276: a type the install doesn't offer is read-only, whatever its flags.
describe("resolveCapabilities — inactive connector type (#1276)", () => {
  it("an inactive type resolves write and push false and keeps read", () => {
    const definition = {
      isActive: false,
      capabilityFlags: { read: true, write: true, push: true },
    };
    const instance = {
      enabledCapabilityFlags: { read: true, write: true, push: true },
    };
    expect(resolveCapabilities(definition, instance)).toEqual({
      read: true,
      write: false,
      push: false,
    });
  });

  it("an active type resolves as before", () => {
    const definition = {
      isActive: true,
      capabilityFlags: { read: true, write: true, push: true },
    };
    const instance = { enabledCapabilityFlags: { push: false } };
    expect(resolveCapabilities(definition, instance)).toEqual({
      read: true,
      write: true,
      push: false,
    });
  });
});

// #1276: create and edit refuse a flag above the type's ceiling the same way.
describe("assertFlagsWithinCeiling (#1276)", () => {
  const ceiling = { read: true, write: false, sync: false, push: false };

  it.each<["write" | "sync" | "push", string]>([
    ["write", "writes"],
    ["sync", "sync"],
    ["push", "push"],
  ])("refuses %s above the ceiling with 400 naming it", (flag, noun) => {
    expect(() => assertFlagsWithinCeiling(ceiling, { [flag]: true })).toThrow(
      expect.objectContaining({
        status: 400,
        code: ApiCode.CONNECTOR_INSTANCE_CAPABILITY_NOT_SUPPORTED,
        message: `This connector type does not support ${noun}`,
      })
    );
  });

  it("refuses read when the ceiling lacks it", () => {
    expect(() =>
      assertFlagsWithinCeiling(
        { read: false, write: false, sync: false, push: false },
        { read: true }
      )
    ).toThrow(
      expect.objectContaining({
        message: "This connector type does not support reads",
      })
    );
  });

  it("passes flags within the ceiling, false flags, and no flags", () => {
    expect(() =>
      assertFlagsWithinCeiling(ceiling, { read: true, write: false })
    ).not.toThrow();
    expect(() => assertFlagsWithinCeiling(ceiling, undefined)).not.toThrow();
  });
});

// #1276: the write check reads the type as well as the connection's flags.
describe("assertWriteCapability (#1276)", () => {
  const seed = (
    definition: { isActive: boolean; capabilityFlags: Record<string, boolean> },
    flags: Record<string, boolean> | null
  ) => {
    mockConnEntityFindById.mockResolvedValue({
      id: "e-1",
      connectorInstanceId: "ci-1",
    });
    mockConnInstanceFindById.mockResolvedValue({
      id: "ci-1",
      connectorDefinitionId: "def-1",
      enabledCapabilityFlags: flags,
    });
    mockConnDefFindById.mockResolvedValue({
      id: "def-1",
      display: "Sandbox",
      ...definition,
    });
  };

  it("refuses an inactive type with 409 CONNECTOR_TYPE_NOT_OFFERED", async () => {
    seed(
      { isActive: false, capabilityFlags: { read: true, write: true } },
      { read: true, write: true }
    );
    await expect(assertWriteCapability("e-1")).rejects.toMatchObject({
      status: 409,
      code: ApiCode.CONNECTOR_TYPE_NOT_OFFERED,
      message: "Sandbox isn't available on this install.",
    });
  });

  it("refuses an active type whose connection has write off with 422", async () => {
    seed(
      { isActive: true, capabilityFlags: { read: true, write: true } },
      { read: true, write: false }
    );
    await expect(assertWriteCapability("e-1")).rejects.toMatchObject({
      status: 422,
      code: ApiCode.CONNECTOR_INSTANCE_WRITE_DISABLED,
    });
  });

  it("refuses a connection whose stored write is true when its type can't write", async () => {
    seed(
      { isActive: true, capabilityFlags: { read: true, write: false } },
      { read: true, write: true }
    );
    await expect(assertWriteCapability("e-1")).rejects.toMatchObject({
      status: 422,
      code: ApiCode.CONNECTOR_INSTANCE_WRITE_DISABLED,
    });
  });

  it("passes an active, writable type with write on", async () => {
    seed(
      { isActive: true, capabilityFlags: { read: true, write: true } },
      { read: true, write: true }
    );
    await expect(assertWriteCapability("e-1")).resolves.toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// resolveStationCapabilities
// ---------------------------------------------------------------------------

describe("resolveStationCapabilities", () => {
  it("returns empty array for station with no instances", async () => {
    seedViewChain([]);

    const result = await resolveStationCapabilities("station-1");
    expect(result).toEqual([]);
  });

  it("returns capabilities for each attached instance", async () => {
    seedViewChain([
      { entityId: "e-1", connectorInstanceId: "ci-1" },
      { entityId: "e-2", connectorInstanceId: "ci-2" },
    ]);
    mockConnInstanceFindById.mockImplementation(async (id: unknown) => {
      if (id === "ci-1")
        return {
          id: "ci-1",
          connectorDefinitionId: "cd-1",
          enabledCapabilityFlags: null,
        };
      if (id === "ci-2")
        return {
          id: "ci-2",
          connectorDefinitionId: "cd-2",
          enabledCapabilityFlags: null,
        };
      return null;
    });
    mockConnDefFindById.mockImplementation(async (id: unknown) => {
      if (id === "cd-1")
        return {
          id: "cd-1",
          isActive: true,
          capabilityFlags: { read: true, write: true },
        };
      if (id === "cd-2")
        return {
          id: "cd-2",
          isActive: true,
          capabilityFlags: { read: true, write: false },
        };
      return null;
    });

    const result = await resolveStationCapabilities("station-1");
    expect(result).toEqual([
      {
        connectorInstanceId: "ci-1",
        capabilities: { read: true, write: true, push: false },
      },
      {
        connectorInstanceId: "ci-2",
        capabilities: { read: true, write: false, push: false },
      },
    ]);
  });

  it("respects instance-level override narrowing write to false", async () => {
    seedViewChain([{ entityId: "e-1", connectorInstanceId: "ci-1" }]);
    mockConnInstanceFindById.mockResolvedValue({
      id: "ci-1",
      connectorDefinitionId: "cd-1",
      enabledCapabilityFlags: { write: false },
    });
    mockConnDefFindById.mockResolvedValue({
      id: "cd-1",
      isActive: true,
      capabilityFlags: { read: true, write: true },
    });

    const result = await resolveStationCapabilities("station-1");
    expect(result).toEqual([
      {
        connectorInstanceId: "ci-1",
        capabilities: { read: true, write: false, push: false },
      },
    ]);
  });

  it("inherits definition capabilities when override is null", async () => {
    seedViewChain([{ entityId: "e-1", connectorInstanceId: "ci-1" }]);
    mockConnInstanceFindById.mockResolvedValue({
      id: "ci-1",
      connectorDefinitionId: "cd-1",
      enabledCapabilityFlags: null,
    });
    mockConnDefFindById.mockResolvedValue({
      id: "cd-1",
      isActive: true,
      capabilityFlags: { read: true, write: true },
    });

    const result = await resolveStationCapabilities("station-1");
    expect(result).toEqual([
      {
        connectorInstanceId: "ci-1",
        capabilities: { read: true, write: true, push: false },
      },
    ]);
  });

  it("skips instances with missing definitions", async () => {
    seedViewChain([
      { entityId: "e-1", connectorInstanceId: "ci-1" },
      { entityId: "e-2", connectorInstanceId: "ci-2" },
    ]);
    mockConnInstanceFindById.mockImplementation(async (id: unknown) => {
      if (id === "ci-1")
        return {
          id: "ci-1",
          connectorDefinitionId: "cd-1",
          enabledCapabilityFlags: null,
        };
      if (id === "ci-2")
        return {
          id: "ci-2",
          connectorDefinitionId: "cd-missing",
          enabledCapabilityFlags: null,
        };
      return null;
    });
    mockConnDefFindById.mockImplementation(async (id: unknown) => {
      if (id === "cd-1")
        return {
          id: "cd-1",
          isActive: true,
          capabilityFlags: { read: true, write: true },
        };
      return null; // cd-missing not found
    });

    const result = await resolveStationCapabilities("station-1");
    expect(result).toHaveLength(1);
    expect(result[0].connectorInstanceId).toBe("ci-1");
  });
});

// ---------------------------------------------------------------------------
// assertStationScope
// ---------------------------------------------------------------------------

// #824: the write gate counts the station's directly attached connectors as
// well as those behind its views, matching the per-tool scope checks
// (assertStationScope, the entity-create tool), which use station_instances.
describe("resolveStationCapabilities — attached connectors (#824)", () => {
  const writableInstance = () => {
    mockConnInstanceFindById.mockResolvedValue({
      id: "ci-1",
      connectorDefinitionId: "cd-1",
      enabledCapabilityFlags: null,
    });
    mockConnDefFindById.mockResolvedValue({
      id: "cd-1",
      isActive: true,
      capabilityFlags: { read: true, write: true },
    });
  };

  it("resolves a directly attached connector on a station with no views", async () => {
    seedViewChain([]);
    mockFindByStationId.mockResolvedValue([{ connectorInstanceId: "ci-1" }]);
    writableInstance();

    expect(await resolveStationCapabilities("station-1")).toEqual([
      {
        connectorInstanceId: "ci-1",
        capabilities: { read: true, write: true, push: false },
      },
    ]);
  });

  it("lists an instance reached both directly and through a view once", async () => {
    seedViewChain([{ entityId: "e-1", connectorInstanceId: "ci-1" }]);
    mockFindByStationId.mockResolvedValue([{ connectorInstanceId: "ci-1" }]);
    writableInstance();

    const result = await resolveStationCapabilities("station-1");
    expect(result.map((r) => r.connectorInstanceId)).toEqual(["ci-1"]);
  });

  it("keeps an instance reached only through a view", async () => {
    seedViewChain([{ entityId: "e-1", connectorInstanceId: "ci-1" }]);
    writableInstance();

    const result = await resolveStationCapabilities("station-1");
    expect(result.map((r) => r.connectorInstanceId)).toEqual(["ci-1"]);
  });
});

describe("assertStationScope", () => {
  it("passes for entity belonging to an attached instance", async () => {
    mockConnEntityFindById.mockResolvedValue({
      id: "entity-1",
      connectorInstanceId: "ci-1",
    });
    mockFindByStationId.mockResolvedValue([
      { connectorInstanceId: "ci-1", stationId: "station-1" },
    ]);

    await expect(
      assertStationScope("station-1", "entity-1")
    ).resolves.toBeUndefined();
  });

  it("throws CONNECTOR_ENTITY_NOT_FOUND for non-existent entity", async () => {
    mockConnEntityFindById.mockResolvedValue(null);

    await expect(
      assertStationScope("station-1", "entity-missing")
    ).rejects.toMatchObject({
      code: "CONNECTOR_ENTITY_NOT_FOUND",
    });
  });

  it("throws STATION_SCOPE_VIOLATION for cross-station entity", async () => {
    mockConnEntityFindById.mockResolvedValue({
      id: "entity-1",
      connectorInstanceId: "ci-other",
    });
    mockFindByStationId.mockResolvedValue([
      { connectorInstanceId: "ci-1", stationId: "station-1" },
    ]);

    await expect(
      assertStationScope("station-1", "entity-1")
    ).rejects.toMatchObject({
      code: "STATION_SCOPE_VIOLATION",
    });
  });
});

// #827: the per-item scope check uses the same reach as the write gate:
// connectors attached directly, plus everything behind the station's views.
describe("assertStationScope — station reach through views (#827)", () => {
  it("passes for an entity reached only through a view", async () => {
    seedViewChain([{ entityId: "e-view", connectorInstanceId: "ci-1" }]);

    await expect(
      assertStationScope("station-1", "e-view")
    ).resolves.toBeUndefined();
  });

  it("refuses a sibling entity on a connector reached only through another entity's view", async () => {
    seedViewChain([{ entityId: "e-view", connectorInstanceId: "ci-1" }]);
    const viewLookup = mockConnEntityFindById.getMockImplementation()!;
    mockConnEntityFindById.mockImplementation(async (id: unknown) =>
      id === "e-sibling" ? { id, connectorInstanceId: "ci-1" } : viewLookup(id)
    );

    await expect(
      assertStationScope("station-1", "e-sibling")
    ).rejects.toMatchObject({ code: "STATION_SCOPE_VIOLATION" });
  });

  it("passes for an entity on a directly attached connector, with no views", async () => {
    seedViewChain([]);
    mockFindByStationId.mockResolvedValue([{ connectorInstanceId: "ci-1" }]);
    mockConnEntityFindById.mockResolvedValue({
      id: "e-1",
      connectorInstanceId: "ci-1",
    });

    await expect(
      assertStationScope("station-1", "e-1")
    ).resolves.toBeUndefined();
  });

  it("refuses an entity the station reaches neither way", async () => {
    seedViewChain([{ entityId: "e-view", connectorInstanceId: "ci-1" }]);
    const viewLookup = mockConnEntityFindById.getMockImplementation()!;
    mockConnEntityFindById.mockImplementation(async (id: unknown) =>
      id === "e-far" ? { id, connectorInstanceId: "ci-far" } : viewLookup(id)
    );

    await expect(
      assertStationScope("station-1", "e-far")
    ).rejects.toMatchObject({ code: "STATION_SCOPE_VIOLATION" });
  });
});

// ---------------------------------------------------------------------------
// resolveEntityCapabilities
// ---------------------------------------------------------------------------

describe("resolveEntityCapabilities", () => {
  it("returns capability map keyed by entity ID", async () => {
    seedViewChain([
      { entityId: "entity-1", connectorInstanceId: "ci-1" },
      { entityId: "entity-2", connectorInstanceId: "ci-1" },
    ]);
    mockConnInstanceFindById.mockResolvedValue({
      id: "ci-1",
      connectorDefinitionId: "cd-1",
      enabledCapabilityFlags: null,
    });
    mockConnDefFindById.mockResolvedValue({
      id: "cd-1",
      isActive: true,
      capabilityFlags: { read: true, write: true },
    });

    const result = await resolveEntityCapabilities("station-1");
    expect(result).toEqual({
      "entity-1": { read: true, write: true, push: false },
      "entity-2": { read: true, write: true, push: false },
    });
  });

  it("returns empty map for station with no instances", async () => {
    seedViewChain([]);

    const result = await resolveEntityCapabilities("station-1");
    expect(result).toEqual({});
  });

  // #1276: the agent read a bare write:false as the user's permission.
  it("gives the type as the reason when the install doesn't offer it", async () => {
    seedViewChain([{ entityId: "entity-1", connectorInstanceId: "ci-1" }]);
    mockConnInstanceFindById.mockResolvedValue({
      id: "ci-1",
      connectorDefinitionId: "cd-1",
      enabledCapabilityFlags: { read: true, write: true },
    });
    mockConnDefFindById.mockResolvedValue({
      id: "cd-1",
      display: "Sandbox",
      isActive: false,
      capabilityFlags: { read: true, write: true },
    });

    const result = await resolveEntityCapabilities("station-1");
    expect(result).toEqual({
      "entity-1": {
        read: true,
        write: false,
        push: false,
        readOnlyReason: "Sandbox isn't available on this install.",
      },
    });
  });
});
