import {
  ConnectorInstanceListRequestQuerySchema,
  CuratedViewListRequestQuerySchema,
  CuratedViewListItemSchema,
  PortalResultListRequestQuerySchema,
  StationListRequestQuerySchema,
  StationWithToolpacksSchema,
  TaggedObjectListRequestQuerySchema,
  TaggedObjectListResponsePayloadSchema,
} from "../../contracts/index.js";

const QUERIES = [
  ["stations", StationListRequestQuerySchema],
  ["pins", PortalResultListRequestQuerySchema],
  ["connector instances", ConnectorInstanceListRequestQuerySchema],
  ["curated views", CuratedViewListRequestQuerySchema],
] as const;

describe("tag list filter (#1070)", () => {
  it.each(QUERIES)("the %s list query accepts tagIds", (_name, schema) => {
    const parsed = schema.parse({ tagIds: "t1,t2" });
    expect(parsed.tagIds).toBe("t1,t2");
  });

  it.each(QUERIES)("the %s list query leaves tagIds unset", (_name, schema) => {
    expect(schema.parse({}).tagIds).toBeUndefined();
  });
});

describe("tagged list rows (#1070)", () => {
  const tag = {
    id: "tag-1",
    created: 1,
    createdBy: "u",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
    organizationId: "org-1",
    name: "Finance",
    color: null,
    description: null,
  };

  it("a station row may carry its tags", () => {
    const row = StationWithToolpacksSchema.shape.tags.parse([tag]);
    expect(row).toHaveLength(1);
  });

  it("a curated view row's tags are optional", () => {
    expect(CuratedViewListItemSchema.shape.tags.parse(undefined)).toBe(
      undefined
    );
  });
});

describe("tagged object list (#1082)", () => {
  it("defaults limit to 20 and offset to 0", () => {
    const parsed = TaggedObjectListRequestQuerySchema.parse({});
    expect(parsed).toEqual({ limit: 20, offset: 0 });
  });

  it("caps limit at 100", () => {
    expect(
      TaggedObjectListRequestQuerySchema.parse({ limit: "500" }).limit
    ).toBe(100);
  });

  it("accepts sortBy and sortOrder and drops them", () => {
    const parsed = TaggedObjectListRequestQuerySchema.parse({
      sortBy: "name",
      sortOrder: "asc",
      search: "fin",
    });
    expect(parsed).toEqual({ limit: 20, offset: 0, search: "fin" });
  });

  it("parses the payload and refuses an unknown type", () => {
    const payload = {
      objects: [{ type: "station", id: "s1", name: "Ops" }],
      total: 1,
      limit: 20,
      offset: 0,
    };
    expect(
      TaggedObjectListResponsePayloadSchema.parse(payload).objects
    ).toHaveLength(1);
    expect(
      TaggedObjectListResponsePayloadSchema.safeParse({
        ...payload,
        objects: [{ type: "portal", id: "p1", name: "x" }],
      }).success
    ).toBe(false);
  });
});
