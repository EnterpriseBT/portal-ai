/**
 * #1248: the views a reader may stand in for a viewer pin's sources.
 */
import { jest, describe, it, expect, beforeEach } from "@jest/globals";

import { ApiCode } from "../../constants/api-codes.constants.js";

type View = {
  id: string;
  label: string;
  organizationId: string;
  connectorEntityId: string;
  createdBy: string;
};

const mockFindViews = jest.fn<(entityId: string) => Promise<View[]>>();
const mockFindChoices =
  jest.fn<
    (
      pinId: string,
      userId: string
    ) => Promise<Array<{ viewKey: string; curatedViewId: string }>>
  >();
const mockUpsert = jest.fn<(row: unknown) => Promise<unknown>>();
jest.unstable_mockModule("../../services/db.service.js", () => ({
  DbService: {
    repository: {
      curatedViews: { findByConnectorEntityId: mockFindViews },
      connectorEntities: {
        findById: async (id: string) =>
          id === "e-1" ? { id, label: "Deals" } : undefined,
      },
      pinViewerSources: {
        findForViewer: mockFindChoices,
        upsertChoice: mockUpsert,
      },
    },
  },
}));

let readable = new Set<string>();
jest.unstable_mockModule("../../services/permission.service.js", () => ({
  PermissionService: {
    loadSetForPrincipal: async () => ({
      can: (_action: string, object: { id: string }) => readable.has(object.id),
    }),
  },
}));

const mockGranted = jest.fn<() => Promise<unknown>>();
let projections: Record<string, string[]> = {};
jest.unstable_mockModule("../../services/portal-sql.service.js", () => ({
  stationScope: (stationId: string) => ({ kind: "station", stationId }),
  SOURCE_VIEW_KEY: "source",
  PortalSqlService: {
    entityColumnNames: async () => ["c_name", "c_amount", "c_region"],
    projectedColumns: async (view: View) =>
      (projections[view.id] ?? []).map((columnName) => ({ columnName })),
    resolveGrantedViewColumns: mockGranted,
  },
}));

const { ViewerSourceService } =
  await import("../../services/viewer-source.service.js");

const pin = (sql = `SELECT "c_name", c_amount FROM deals`) => ({
  id: "pin-1",
  organizationId: "org-1",
  content: {
    pipeline: {
      sql,
      stationId: "st-1",
      organizationId: "org-1",
      sources: [{ key: "deals", viewId: "v-all", connectorEntityId: "e-1" }],
    },
  },
});

const view = (id: string, label: string, org = "org-1"): View => ({
  id,
  label,
  organizationId: org,
  connectorEntityId: "e-1",
  createdBy: "someone",
});

describe("ViewerSourceService (#1248)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    readable = new Set();
    projections = {};
    mockFindChoices.mockResolvedValue([]);
  });

  it("offers the reader's readable views of the source's entity, in this org, by label", async () => {
    mockFindViews.mockResolvedValue([
      view("v-west", "West deals"),
      view("v-east", "East deals"),
      view("v-hidden", "Hidden deals"),
      view("v-other-org", "Another org's deals", "org-2"),
    ]);
    readable = new Set(["v-west", "v-east", "v-other-org"]);
    for (const id of ["v-west", "v-east", "v-hidden", "v-other-org"]) {
      projections[id] = ["c_name", "c_amount"];
    }
    const [source] = await ViewerSourceService.candidates(pin(), "u-1");
    expect(source).toEqual({
      key: "deals",
      connectorEntityId: "e-1",
      entityLabel: "Deals",
      views: [
        { id: "v-east", label: "East deals" },
        { id: "v-west", label: "West deals" },
      ],
    });
  });

  it("leaves out a view missing a column the query names, but not one the query doesn't use", async () => {
    mockFindViews.mockResolvedValue([
      view("v-no-amount", "No amount"),
      view("v-no-region", "No region"),
    ]);
    readable = new Set(["v-no-amount", "v-no-region"]);
    projections = {
      "v-no-amount": ["c_name", "c_region"],
      "v-no-region": ["c_name", "c_amount"],
    };
    const [source] = await ViewerSourceService.candidates(pin(), "u-1");
    expect(source!.views.map((v) => v.id)).toEqual(["v-no-region"]);
  });

  it("stands in the reader's choice, or the first candidate when the choice is gone", async () => {
    mockFindViews.mockResolvedValue([
      view("v-east", "East deals"),
      view("v-west", "West deals"),
    ]);
    readable = new Set(["v-east", "v-west"]);
    projections = {
      "v-east": ["c_name", "c_amount"],
      "v-west": ["c_name", "c_amount"],
    };
    mockFindChoices.mockResolvedValue([
      { viewKey: "deals", curatedViewId: "v-west" },
    ]);
    expect(await ViewerSourceService.aliasesFor(pin(), "u-1")).toEqual([
      { key: "deals", curatedViewId: "v-west" },
    ]);
    readable = new Set(["v-east"]);
    const [state] = await ViewerSourceService.state(pin(), "u-1");
    expect(state).toMatchObject({
      chosenViewId: "v-west",
      effectiveViewId: "v-east",
    });
  });

  it("has no aliases for a reader with no view to stand in", async () => {
    mockFindViews.mockResolvedValue([view("v-west", "West deals")]);
    projections = { "v-west": ["c_name", "c_amount"] };
    expect(await ViewerSourceService.aliasesFor(pin(), "u-1")).toBeNull();
  });

  it("records a candidate as the reader's choice, and refuses anything else", async () => {
    mockFindViews.mockResolvedValue([
      view("v-west", "West deals"),
      view("v-hidden", "Hidden deals"),
    ]);
    readable = new Set(["v-west"]);
    projections = {
      "v-west": ["c_name", "c_amount"],
      "v-hidden": ["c_name", "c_amount"],
    };
    await expect(
      ViewerSourceService.choose(pin(), "u-1", "deals", "v-hidden")
    ).rejects.toMatchObject({
      status: 422,
      code: ApiCode.PORTAL_RESULT_SOURCE_INVALID,
    });
    await expect(
      ViewerSourceService.choose(pin(), "u-1", "nope", "v-west")
    ).rejects.toMatchObject({ code: ApiCode.PORTAL_RESULT_SOURCE_INVALID });
    expect(mockUpsert).not.toHaveBeenCalled();
    await ViewerSourceService.choose(pin(), "u-1", "deals", "v-west");
    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: "org-1",
        portalResultId: "pin-1",
        userId: "u-1",
        viewKey: "deals",
        curatedViewId: "v-west",
        createdBy: "u-1",
      })
    );
  });
});

describe("ViewerSourceService.recordSources (#1248)", () => {
  it("records the curated views the query reads, not the session's _meta_ catalogue", async () => {
    mockGranted.mockResolvedValue({
      views: [
        {
          view: { id: "v-1", key: "deals", connectorEntityId: "e-1" },
          columns: [],
        },
      ],
    });
    await expect(
      ViewerSourceService.recordSources(
        {
          sql: `SELECT d.c_name FROM deals d JOIN _meta_entities m ON true`,
          stationId: "st-1",
        },
        "org-1",
        { type: "user", userId: "u-1" } as never
      )
    ).resolves.toEqual([
      { key: "deals", viewId: "v-1", connectorEntityId: "e-1" },
    ]);
  });

  it("refuses when a view the query reads isn't readable with the access", async () => {
    mockGranted.mockResolvedValue({ views: [] });
    await expect(
      ViewerSourceService.recordSources(
        { sql: `SELECT c_name FROM deals`, stationId: "st-1" },
        "org-1",
        { type: "user", userId: "u-1" } as never
      )
    ).resolves.toBeNull();
  });
});
