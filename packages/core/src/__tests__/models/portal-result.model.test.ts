import {
  PortalResultModel,
  PortalResultModelFactory,
  PortalResultSchema,
  PortalResultTypeSchema,
  pinSourceOf,
} from "../../models/portal-result.model.js";
import {
  UUID_REGEX,
  StubIDFactory,
  buildCoreModelFactory,
} from "../test-utils.js";

// ── Helpers ──────────────────────────────────────────────────────────

const validPortalResultFields = {
  organizationId: "org-1",
  stationId: "station-1" as string | null,
  curatedViewId: null as string | null,
  connectorEntityId: null as string | null,
  portalId: "portal-1",
  messageId: null,
  blockIndex: null,
  name: "Q4 Revenue Table",
  type: "data-table" as const,
  content: { columns: ["quarter", "revenue"], rows: [] },
  definerPrincipalType: "user" as const,
  definerPrincipalId: "user-1",
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
};

// ── Tests ────────────────────────────────────────────────────────────

describe("PortalResultSchema", () => {
  // #1389: a pin has exactly one source: a station, a view or an entity.
  describe("source", () => {
    const base = {
      id: "pr-1",
      created: Date.now(),
      createdBy: "user-1",
      ...validPortalResultFields,
      stationId: null,
      portalId: null,
    };

    it.each([
      ["station", { stationId: "station-1" }],
      ["view", { curatedViewId: "view-1" }],
      ["entity", { connectorEntityId: "entity-1" }],
    ])("accepts a %s source alone", (_label, source) => {
      expect(PortalResultSchema.safeParse({ ...base, ...source }).success).toBe(
        true
      );
    });

    it("refuses a pin with no source", () => {
      const result = PortalResultSchema.safeParse(base);
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues[0]?.message).toBe(
          "A pin has exactly one source"
        );
      }
    });

    it("refuses a pin with two sources", () => {
      expect(
        PortalResultSchema.safeParse({
          ...base,
          stationId: "station-1",
          curatedViewId: "view-1",
        }).success
      ).toBe(false);
      expect(
        PortalResultSchema.safeParse({
          ...base,
          curatedViewId: "view-1",
          connectorEntityId: "entity-1",
        }).success
      ).toBe(false);
    });
  });

  describe("pinSourceOf", () => {
    const none = {
      stationId: null,
      curatedViewId: null,
      connectorEntityId: null,
    };

    it("maps each source to its kind", () => {
      expect(pinSourceOf({ ...none, stationId: "s" })).toEqual({
        kind: "station",
        stationId: "s",
      });
      expect(pinSourceOf({ ...none, curatedViewId: "v" })).toEqual({
        kind: "curated_view",
        curatedViewId: "v",
      });
      expect(pinSourceOf({ ...none, connectorEntityId: "e" })).toEqual({
        kind: "connector_entity",
        connectorEntityId: "e",
      });
    });

    it("throws on no source or two", () => {
      expect(() => pinSourceOf(none)).toThrow();
      expect(() =>
        pinSourceOf({ ...none, stationId: "s", curatedViewId: "v" })
      ).toThrow();
    });
  });

  // #640: every pin names the principal its data executes as.
  it("requires the definer", () => {
    const data = {
      id: "pr-1",
      created: Date.now(),
      createdBy: "user-1",
      ...validPortalResultFields,
    };
    const { definerPrincipalId: _id, ...withoutId } = data;
    const { definerPrincipalType: _type, ...withoutType } = data;
    expect(PortalResultSchema.safeParse(data).success).toBe(true);
    expect(PortalResultSchema.safeParse(withoutId).success).toBe(false);
    expect(PortalResultSchema.safeParse(withoutType).success).toBe(false);
  });

  // #1248: a pin runs as a person, a group, or each viewer.
  it("admits a user, group or viewer definer and nothing else", () => {
    const base = {
      id: "pr-1",
      created: Date.now(),
      createdBy: "user-1",
      ...validPortalResultFields,
    };
    expect(
      PortalResultSchema.safeParse({
        ...base,
        definerPrincipalType: "group",
        definerPrincipalId: "group-1",
      }).success
    ).toBe(true);
    expect(
      PortalResultSchema.safeParse({
        ...base,
        definerPrincipalType: "viewer",
        definerPrincipalId: null,
      }).success
    ).toBe(true);
    expect(
      PortalResultSchema.safeParse({ ...base, definerPrincipalType: "role" })
        .success
    ).toBe(false);
  });

  it("names a definer id exactly when the pin doesn't run as each viewer", () => {
    const base = {
      id: "pr-1",
      created: Date.now(),
      createdBy: "user-1",
      ...validPortalResultFields,
    };
    expect(
      PortalResultSchema.safeParse({
        ...base,
        definerPrincipalType: "viewer",
        definerPrincipalId: "user-1",
      }).success
    ).toBe(false);
    for (const type of ["user", "group"] as const) {
      expect(
        PortalResultSchema.safeParse({
          ...base,
          definerPrincipalType: type,
          definerPrincipalId: null,
        }).success
      ).toBe(false);
    }
  });

  it("should accept valid data with all fields", () => {
    const data = {
      id: "pr-1",
      created: Date.now(),
      createdBy: "user-1",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
      organizationId: "org-1",
      stationId: "station-1",
      curatedViewId: null,
      connectorEntityId: null,
      portalId: "portal-1",
      messageId: null,
      blockIndex: null,
      name: "Q4 Revenue Table",
      type: "data-table",
      content: { columns: ["quarter", "revenue"], rows: [] },
      definerPrincipalType: "user",
      definerPrincipalId: "user-1",
    };
    const result = PortalResultSchema.safeParse(data);
    expect(result.success).toBe(true);
  });

  it("should reject empty name", () => {
    const data = {
      id: "pr-1",
      created: Date.now(),
      createdBy: "user-1",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
      organizationId: "org-1",
      stationId: "station-1",
      curatedViewId: null,
      connectorEntityId: null,
      portalId: null,
      name: "",
      type: "text",
      content: {},
    };
    const result = PortalResultSchema.safeParse(data);
    expect(result.success).toBe(false);
  });

  it("should accept portalId: null", () => {
    const data = {
      id: "pr-1",
      created: Date.now(),
      createdBy: "user-1",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
      organizationId: "org-1",
      stationId: "station-1",
      curatedViewId: null,
      connectorEntityId: null,
      portalId: null,
      messageId: null,
      blockIndex: null,
      name: "Summary",
      type: "text",
      content: { body: "hello" },
      definerPrincipalType: "user",
      definerPrincipalId: "user-1",
    };
    const result = PortalResultSchema.safeParse(data);
    expect(result.success).toBe(true);
  });

  it("should reject invalid type", () => {
    const data = {
      id: "pr-1",
      created: Date.now(),
      createdBy: "user-1",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
      organizationId: "org-1",
      stationId: "station-1",
      curatedViewId: null,
      connectorEntityId: null,
      portalId: null,
      name: "Bad Type",
      type: "pie-chart",
      content: {},
    };
    const result = PortalResultSchema.safeParse(data);
    expect(result.success).toBe(false);
  });

  it('should accept type "text"', () => {
    const data = {
      id: "pr-1",
      created: Date.now(),
      createdBy: "user-1",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
      organizationId: "org-1",
      stationId: "station-1",
      curatedViewId: null,
      connectorEntityId: null,
      portalId: "portal-1",
      messageId: null,
      blockIndex: null,
      name: "Text Result",
      type: "text",
      content: { body: "Some text" },
      definerPrincipalType: "user",
      definerPrincipalId: "user-1",
    };
    const result = PortalResultSchema.safeParse(data);
    expect(result.success).toBe(true);
  });

  it('should accept type "data-table"', () => {
    const data = {
      id: "pr-1",
      created: Date.now(),
      createdBy: "user-1",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
      organizationId: "org-1",
      stationId: "station-1",
      curatedViewId: null,
      connectorEntityId: null,
      portalId: "portal-1",
      messageId: null,
      blockIndex: null,
      name: "Table Result",
      type: "data-table",
      content: { columns: ["a"], rows: [{ a: 1 }] },
      definerPrincipalType: "user",
      definerPrincipalId: "user-1",
    };
    const result = PortalResultSchema.safeParse(data);
    expect(result.success).toBe(true);
  });

  // #272: the Vega tools and their result types are removed — the
  // portal-result vocabulary is `text` | `data-table` only.
  it('should reject the retired type "vega-lite"', () => {
    const result = PortalResultTypeSchema.safeParse("vega-lite");
    expect(result.success).toBe(false);
  });

  it('should reject the retired type "vega"', () => {
    const result = PortalResultTypeSchema.safeParse("vega");
    expect(result.success).toBe(false);
  });

  // #312: durable viz kinds join the pinnable vocabulary.
  it('should accept type "d3"', () => {
    const result = PortalResultTypeSchema.safeParse("d3");
    expect(result.success).toBe(true);
  });

  it('should accept type "geo"', () => {
    const result = PortalResultTypeSchema.safeParse("geo");
    expect(result.success).toBe(true);
  });

  // #640: a pin stores no snapshot, so it has no snapshot clock.
  it("carries no snapshotUpdatedAt", () => {
    expect(PortalResultSchema.shape).not.toHaveProperty("snapshotUpdatedAt");
  });
});

describe("PortalResultModelFactory", () => {
  describe("constructor", () => {
    it("should accept a CoreModelFactory", () => {
      const coreModelFactory = buildCoreModelFactory();
      const factory = new PortalResultModelFactory({ coreModelFactory });
      expect(factory).toBeInstanceOf(PortalResultModelFactory);
    });
  });

  describe("create", () => {
    let factory: PortalResultModelFactory;
    let stubIdFactory: StubIDFactory;

    beforeEach(() => {
      stubIdFactory = new StubIDFactory("test-id");
      factory = new PortalResultModelFactory({
        coreModelFactory: buildCoreModelFactory(stubIdFactory),
      });
    });

    it("should return a PortalResultModel instance", () => {
      const model = factory.create("user-1");
      expect(model).toBeInstanceOf(PortalResultModel);
    });

    it("should assign the generated id from the underlying CoreModelFactory", () => {
      const model = factory.create("user-1");
      expect(model.toJSON().id).toBe("test-id-1");
    });

    it("should set the createdBy field to the provided value", () => {
      const model = factory.create("admin-42");
      expect(model.toJSON().createdBy).toBe("admin-42");
    });

    it("should set a created timestamp", () => {
      const before = Date.now();
      const model = factory.create("user-1");
      const after = Date.now();
      const created = model.toJSON().created;

      expect(created).toBeDefined();
      expect(created).toBeGreaterThanOrEqual(before);
      expect(created).toBeLessThanOrEqual(after);
    });

    it("should not set updated, updatedBy, deleted, or deletedBy", () => {
      const json = factory.create("user-1").toJSON();

      expect(json.updated).toBeNull();
      expect(json.updatedBy).toBeNull();
      expect(json.deleted).toBeNull();
      expect(json.deletedBy).toBeNull();
    });

    it("should produce unique ids across multiple calls", () => {
      const defaultFactory = new PortalResultModelFactory({
        coreModelFactory: buildCoreModelFactory(),
      });
      const ids = new Set(
        Array.from({ length: 50 }, () => defaultFactory.create("u").toJSON().id)
      );
      expect(ids.size).toBe(50);
    });

    it("should produce ids matching UUID format when using the default IDFactory", () => {
      const defaultFactory = new PortalResultModelFactory({
        coreModelFactory: buildCoreModelFactory(),
      });
      const model = defaultFactory.create("user-1");
      expect(model.toJSON().id).toMatch(UUID_REGEX);
    });

    it("should return a different instance on each call", () => {
      const a = factory.create("user-a");
      const b = factory.create("user-b");

      expect(a).not.toBe(b);
      expect(a.toJSON().id).not.toBe(b.toJSON().id);
    });

    it("should expose the PortalResultSchema via the schema getter", () => {
      const model = factory.create("user-1");
      const shape = model.schema.shape;
      expect(shape).toHaveProperty("organizationId");
      expect(shape).toHaveProperty("stationId");
      expect(shape).toHaveProperty("portalId");
      expect(shape).toHaveProperty("name");
      expect(shape).toHaveProperty("type");
      expect(shape).toHaveProperty("content");
      expect(shape).toHaveProperty("definerPrincipalType");
      expect(shape).toHaveProperty("definerPrincipalId");
    });

    it("should allow updating domain fields after creation", () => {
      const model = factory.create("user-1");
      model.update(validPortalResultFields);

      const json = model.toJSON();
      expect(json.organizationId).toBe("org-1");
      expect(json.stationId).toBe("station-1");
      expect(json.portalId).toBe("portal-1");
      expect(json.name).toBe("Q4 Revenue Table");
      expect(json.type).toBe("data-table");
      expect(json.content).toEqual({
        columns: ["quarter", "revenue"],
        rows: [],
      });
      expect(json.id).toBe("test-id-1");
      expect(json.createdBy).toBe("user-1");
    });

    it("should pass validation when all required fields are set", () => {
      const model = factory.create("system");
      model.update(validPortalResultFields);

      const result = model.validate();
      expect(result.success).toBe(true);
    });

    it("should fail validation when domain-specific required fields are missing", () => {
      const model = factory.create("user-1");
      model.update({
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      });

      const result = model.validate();
      expect(result.success).toBe(false);
      if (!result.success) {
        const paths = result.error.issues.map(
          (i: { path: unknown[] }) => i.path[0]
        );
        expect(paths).toContain("organizationId");
        expect(paths).toContain("name");
      }
    });
  });
});
