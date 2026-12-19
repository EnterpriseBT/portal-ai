import { jest, describe, it, expect, beforeEach } from "@jest/globals";

import { ApiCode } from "../../constants/api-codes.constants.js";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

type User = { id: string; name: string | null; email: string | null };

const mockMembership =
  jest.fn<(orgId: string, userId: string) => Promise<unknown>>();
const mockUsersFindMany = jest.fn<(where: unknown) => Promise<User[]>>();

const mockFindPin = jest.fn<(id: string) => Promise<unknown>>();
type Group = { id: string; organizationId: string; name: string };
const mockFindGroup = jest.fn<(id: string) => Promise<Group | undefined>>();
const mockGroupsFindMany = jest.fn<(where: unknown) => Promise<Group[]>>();
const mockCan = jest.fn<(action: string, object: unknown) => boolean>();

jest.unstable_mockModule("../../services/db.service.js", () => ({
  DbService: {
    repository: {
      organizationUsers: { findByOrganizationAndUser: mockMembership },
      users: { findMany: mockUsersFindMany },
      portalResults: { findById: mockFindPin },
      groups: { findById: mockFindGroup, findMany: mockGroupsFindMany },
    },
  },
}));

class GroupNotFoundForPrincipalError extends Error {}
jest.unstable_mockModule("../../services/permission.service.js", () => ({
  GroupNotFoundForPrincipalError,
  PermissionService: {
    loadSet: async () => ({ can: mockCan }),
  },
}));

const mockExplain = jest.fn<(params: unknown) => Promise<unknown>>();
jest.unstable_mockModule("../../services/portal-sql.service.js", () => ({
  stationScope: (stationId: string) => ({ kind: "station", stationId }),
  SOURCE_VIEW_KEY: "source",
  userPrincipal: (userId: string) => ({ type: "user", userId }),
  sessionExecutionKey: (
    p: {
      type: string;
      userId?: string;
      groupId?: string;
    },
    opts?: {
      aliases?: Array<{ key: string; curatedViewId: string }>;
      source?: {
        base?: { curatedViewId?: string; connectorEntityId?: string } | null;
      };
    }
  ) =>
    `${p.type}:${p.userId ?? p.groupId}` +
    (opts?.aliases?.length
      ? `:a${opts.aliases.map((a) => `${a.key}=${a.curatedViewId}`).join(",")}`
      : "") +
    (opts?.source?.base?.curatedViewId
      ? `:b:view:${opts.source.base.curatedViewId}`
      : opts?.source?.base?.connectorEntityId
        ? `:b:entity:${opts.source.base.connectorEntityId}`
        : ""),
  PortalSqlService: { explainSqlQuery: mockExplain },
}));

const mockSourcesOf = jest.fn<(row: unknown) => unknown[] | null>();
const mockAliasesFor =
  jest.fn<
    (
      row: unknown,
      userId: string
    ) => Promise<Array<{ key: string; curatedViewId: string }> | null>
  >();
const mockBaseFor =
  jest.fn<
    (
      row: unknown,
      userId: string
    ) => Promise<
      | { kind: "curated_view"; curatedViewId: string }
      | { kind: "connector_entity"; connectorEntityId: string }
      | null
    >
  >();
jest.unstable_mockModule("../../services/viewer-source.service.js", () => ({
  ViewerSourceService: {
    sourcesOf: mockSourcesOf,
    aliasesFor: mockAliasesFor,
    baseFor: mockBaseFor,
  },
}));

const {
  PinDefinerService,
  DefinerAccessLostError,
  DefinerGroupDeletedError,
  ViewerNoSourceError,
} = await import("../../services/pin-definer.service.js");
const { ApiError } = await import("../../services/http.service.js");
const { SourceUnreadableError } =
  await import("../../services/pin-source.service.js");
const { STALE_REFERENCE } =
  await import("../../services/portal-sql-validation.util.js");

function pin(
  over: Partial<{
    id: string;
    definerPrincipalType: "user" | "group" | "viewer";
    definerPrincipalId: string | null;
  }> = {}
) {
  return {
    id: "pin-1",
    organizationId: "org-1",
    // #1389: a pin of a portal result has its station.
    stationId: "st-1" as string | null,
    curatedViewId: null as string | null,
    connectorEntityId: null as string | null,
    definerPrincipalType: "user" as "user" | "group" | "viewer",
    definerPrincipalId: "definer-1" as string | null,
    ...over,
  };
}
const groupPin = (id = "grp-1") =>
  pin({ definerPrincipalType: "group", definerPrincipalId: id });
const viewerPin = () =>
  pin({ definerPrincipalType: "viewer", definerPrincipalId: null });

beforeEach(() => {
  jest.clearAllMocks();
});

describe("PinDefinerService.resolveExecution (#640, #1248)", () => {
  const requester = { userId: "reader-1" };

  it("runs a user pin as its definer while they're an active member", async () => {
    mockMembership.mockResolvedValue({ id: "ou-1" });
    await expect(
      PinDefinerService.resolveExecution(pin(), requester)
    ).resolves.toEqual({
      principal: { type: "user", userId: "definer-1" },
      key: "user:definer-1",
    });
    expect(mockMembership).toHaveBeenCalledWith("org-1", "definer-1");
  });

  it("throws DefinerAccessLostError when the definer has no membership", async () => {
    mockMembership.mockResolvedValue(undefined);
    await expect(
      PinDefinerService.resolveExecution(pin(), requester)
    ).rejects.toBeInstanceOf(DefinerAccessLostError);
  });

  it("runs a group pin as the group, whoever reads it", async () => {
    mockFindGroup.mockResolvedValue({
      id: "grp-1",
      organizationId: "org-1",
      name: "Sales",
    });
    const a = await PinDefinerService.resolveExecution(groupPin(), requester);
    const b = await PinDefinerService.resolveExecution(groupPin(), {
      userId: "reader-2",
    });
    expect(a).toEqual({
      principal: { type: "group", groupId: "grp-1" },
      key: "group:grp-1",
    });
    expect(b.key).toBe(a.key);
    expect(mockMembership).not.toHaveBeenCalled();
  });

  it("keys two groups apart, and a group apart from a user with its id", async () => {
    mockFindGroup.mockImplementation(async (id) => ({
      id,
      organizationId: "org-1",
      name: id,
    }));
    mockMembership.mockResolvedValue({ id: "ou-1" });
    const g1 = await PinDefinerService.resolveExecution(
      groupPin("x"),
      requester
    );
    const g2 = await PinDefinerService.resolveExecution(
      groupPin("y"),
      requester
    );
    const u = await PinDefinerService.resolveExecution(
      pin({ definerPrincipalId: "x" }),
      requester
    );
    expect(new Set([g1.key, g2.key, u.key]).size).toBe(3);
  });

  it("throws DefinerGroupDeletedError for a deleted or another org's group", async () => {
    mockFindGroup.mockResolvedValue(undefined);
    await expect(
      PinDefinerService.resolveExecution(groupPin(), requester)
    ).rejects.toBeInstanceOf(DefinerGroupDeletedError);
    mockFindGroup.mockResolvedValue({
      id: "grp-1",
      organizationId: "org-2",
      name: "Sales",
    });
    await expect(
      PinDefinerService.resolveExecution(groupPin(), requester)
    ).rejects.toBeInstanceOf(DefinerGroupDeletedError);
  });

  describe("a pin of a view or an entity that runs as each viewer (#1389)", () => {
    const sourcePin = () => ({
      ...viewerPin(),
      stationId: null,
      curatedViewId: "view-1",
    });

    it("reads through the reader's base, keyed by it", async () => {
      mockBaseFor.mockResolvedValue({
        kind: "curated_view",
        curatedViewId: "base-1",
      });
      const out = await PinDefinerService.resolveExecution(
        sourcePin(),
        requester
      );
      expect(out).toEqual({
        principal: { type: "user", userId: "reader-1" },
        base: { kind: "curated_view", curatedViewId: "base-1" },
        key: "user:reader-1:b:view:base-1",
      });
      expect(mockSourcesOf).not.toHaveBeenCalled();
    });

    it("gives a reader with no base an empty execution, never a refusal", async () => {
      mockBaseFor.mockResolvedValue(null);
      const out = await PinDefinerService.resolveExecution(
        sourcePin(),
        requester
      );
      expect(out.base).toBeNull();
      expect(out.key).toBe("user:reader-1:b:none");
    });

    it("keys two bases apart", async () => {
      mockBaseFor.mockResolvedValueOnce({
        kind: "connector_entity",
        connectorEntityId: "ent-1",
      });
      mockBaseFor.mockResolvedValueOnce({
        kind: "curated_view",
        curatedViewId: "base-1",
      });
      const a = await PinDefinerService.resolveExecution(
        sourcePin(),
        requester
      );
      const b = await PinDefinerService.resolveExecution(
        sourcePin(),
        requester
      );
      expect(a.key).not.toBe(b.key);
    });
  });

  describe("a pin that runs as each viewer (#1248)", () => {
    const SOURCES = [{ key: "deals", viewId: "v-0", connectorEntityId: "e" }];

    it("runs as the reader, with their stand-in for each source", async () => {
      mockSourcesOf.mockReturnValue(SOURCES);
      mockAliasesFor.mockResolvedValue([
        { key: "deals", curatedViewId: "v-west" },
      ]);
      await expect(
        PinDefinerService.resolveExecution(viewerPin(), requester)
      ).resolves.toEqual({
        principal: { type: "user", userId: "reader-1" },
        aliases: [{ key: "deals", curatedViewId: "v-west" }],
        key: "user:reader-1:adeals=v-west",
      });
      expect(mockAliasesFor).toHaveBeenCalledWith(
        expect.objectContaining({ id: "pin-1" }),
        "reader-1"
      );
      expect(mockMembership).not.toHaveBeenCalled();
    });

    it("keys two readers, and two choices, apart", async () => {
      mockSourcesOf.mockReturnValue(SOURCES);
      mockAliasesFor.mockImplementation(async (_row, userId) => [
        { key: "deals", curatedViewId: `v-${userId}` },
      ]);
      const a = await PinDefinerService.resolveExecution(viewerPin(), {
        userId: "a",
      });
      const b = await PinDefinerService.resolveExecution(viewerPin(), {
        userId: "b",
      });
      expect(a.key).not.toBe(b.key);
    });

    it("refuses a reader with no view to stand in for a source", async () => {
      mockSourcesOf.mockReturnValue(SOURCES);
      mockAliasesFor.mockResolvedValue(null);
      await expect(
        PinDefinerService.resolveExecution(viewerPin(), requester)
      ).rejects.toBeInstanceOf(ViewerNoSourceError);
    });

    it("refuses a viewer pin with no recorded sources", async () => {
      mockSourcesOf.mockReturnValue(null);
      await expect(
        PinDefinerService.resolveExecution(viewerPin(), requester)
      ).rejects.toBeInstanceOf(ViewerNoSourceError);
      expect(mockAliasesFor).not.toHaveBeenCalled();
    });
  });
});

describe("PinDefinerService.unavailableError (#640, #1248)", () => {
  const reader = { canWrite: false, canPublish: false, isDefiner: false };
  const manager = { canWrite: true, canPublish: true, isDefiner: false };

  it("tells only a caller who manages the pin that its definer lost access", () => {
    expect(
      PinDefinerService.unavailableError(
        reader,
        new DefinerAccessLostError("p")
      )
    ).toMatchObject({
      status: 422,
      code: ApiCode.PORTAL_RESULT_DATA_UNAVAILABLE,
    });
    expect(
      PinDefinerService.unavailableError(
        manager,
        new DefinerAccessLostError("p")
      )
    ).toMatchObject({
      status: 422,
      code: ApiCode.PORTAL_RESULT_DEFINER_ACCESS_LOST,
    });
  });

  it("tells only a caller who can publish that the group was deleted", () => {
    const cause = new DefinerGroupDeletedError("p");
    expect(PinDefinerService.unavailableError(reader, cause)).toMatchObject({
      code: ApiCode.PORTAL_RESULT_DATA_UNAVAILABLE,
    });
    expect(
      PinDefinerService.unavailableError(
        { ...manager, canPublish: false },
        cause
      )
    ).toMatchObject({ code: ApiCode.PORTAL_RESULT_DATA_UNAVAILABLE });
    expect(PinDefinerService.unavailableError(manager, cause)).toMatchObject({
      status: 422,
      code: ApiCode.PORTAL_RESULT_DEFINER_GROUP_DELETED,
    });
  });

  // #1389: whoever a pin of a view or an entity runs as can't read it.
  it("treats an unreadable source like a lost view", () => {
    const cause = new SourceUnreadableError("p");
    expect(PinDefinerService.isUnavailable(cause)).toBe(true);
    expect(PinDefinerService.unavailableError(reader, cause)).toMatchObject({
      code: ApiCode.PORTAL_RESULT_DATA_UNAVAILABLE,
    });
    expect(PinDefinerService.unavailableError(manager, cause)).toMatchObject({
      code: ApiCode.PORTAL_RESULT_DEFINER_ACCESS_LOST,
    });
  });

  it("answers a viewer with no source neutrally, whoever asks", () => {
    const out = PinDefinerService.unavailableError(
      manager,
      new ViewerNoSourceError("p")
    );
    expect(out).toMatchObject({
      status: 422,
      code: ApiCode.PORTAL_RESULT_DATA_UNAVAILABLE,
      message: "You can't read any source of this pin's data.",
    });
  });
});

describe("PinDefinerService.describe (#640)", () => {
  it("names the definer by name, then email, then id", async () => {
    mockUsersFindMany.mockResolvedValue([
      { id: "a", name: "Ada", email: "ada@x.io" },
      { id: "b", name: null, email: "bo@x.io" },
    ]);
    const out = await PinDefinerService.describeMany(
      [
        pin({ id: "p1", definerPrincipalId: "a" }),
        pin({ id: "p2", definerPrincipalId: "b" }),
        pin({ id: "p3", definerPrincipalId: "gone" }),
      ],
      "viewer"
    );
    expect(out.get("p1")!).toMatchObject({
      mode: "user",
      definer: { id: "a", displayName: "Ada" },
    });
    expect(out.get("p2")!.definer!.displayName).toBe("bo@x.io");
    expect(out.get("p3")!.definer!.displayName).toBe("gone");
  });

  it("flags viewerIsDefiner only for the definer themselves", async () => {
    mockUsersFindMany.mockResolvedValue([]);
    expect(
      (await PinDefinerService.describe(pin(), "definer-1")).viewerIsDefiner
    ).toBe(true);
    expect(
      (await PinDefinerService.describe(pin(), "someone-else")).viewerIsDefiner
    ).toBe(false);
  });

  it("loads every definer on a page with one users query", async () => {
    mockUsersFindMany.mockResolvedValue([]);
    await PinDefinerService.describeMany(
      [
        pin({ id: "p1", definerPrincipalId: "a" }),
        pin({ id: "p2", definerPrincipalId: "a" }),
        pin({ id: "p3", definerPrincipalId: "b" }),
      ],
      "viewer"
    );
    expect(mockUsersFindMany).toHaveBeenCalledTimes(1);
  });

  it("names a group pin by the group, and never calls a reader its definer (#1248)", async () => {
    mockUsersFindMany.mockResolvedValue([]);
    mockGroupsFindMany.mockResolvedValue([
      { id: "grp-1", organizationId: "org-1", name: "Sales" },
    ]);
    const out = await PinDefinerService.describe(groupPin(), "grp-1");
    expect(out).toEqual({
      mode: "group",
      definer: { id: "grp-1", displayName: "Sales" },
      viewerIsDefiner: false,
    });
  });

  it("names no definer on a pin that runs as each viewer (#1248)", async () => {
    mockUsersFindMany.mockResolvedValue([]);
    mockGroupsFindMany.mockResolvedValue([]);
    const out = await PinDefinerService.describe(viewerPin(), "reader-1");
    expect(out).toEqual({ mode: "viewer", viewerIsDefiner: true });
  });

  it("skips the query for an empty page", async () => {
    const out = await PinDefinerService.describeMany([], "viewer");
    expect(out.size).toBe(0);
    expect(mockUsersFindMany).not.toHaveBeenCalled();
    expect(mockGroupsFindMany).not.toHaveBeenCalled();
  });
});

describe("PinDefinerService.authorizeHandleRead (#640)", () => {
  const ctx = { userId: "sharee", organizationId: "org-1", roles: [] };
  const handle = { portalResultId: "pin-1", executionKey: "user:definer-1" };
  const PIPELINE = {
    sql: 'SELECT c_email FROM "contacts"',
    stationId: "st-1",
    organizationId: "org-1",
  };
  const row = {
    ...pin(),
    createdBy: "definer-1",
    content: { columns: ["c_email"], pipeline: PIPELINE },
  };
  const canRead = (action: string) => action === "resource.read";
  const staleView = async () => {
    throw new ApiError(400, ApiCode.PORTAL_SQL_FORBIDDEN, "unknown entity", {
      reason: STALE_REFERENCE,
    });
  };

  beforeEach(() => {
    mockExplain.mockResolvedValue({ totalCost: 1, estimatedRows: 1 });
  });

  it("lets a reader who isn't the definer page the definer's handle", async () => {
    mockFindPin.mockResolvedValue(row);
    mockCan.mockImplementation(canRead);
    mockMembership.mockResolvedValue({ id: "ou-1" });
    await expect(
      PinDefinerService.authorizeHandleRead(handle, ctx)
    ).resolves.toBeUndefined();
  });

  it("answers an expired handle once the pin is unshared, or in another org", async () => {
    mockFindPin.mockResolvedValue(row);
    mockCan.mockReturnValue(false);
    await expect(
      PinDefinerService.authorizeHandleRead(handle, ctx)
    ).rejects.toMatchObject({ status: 404, code: ApiCode.READ_HANDLE_EXPIRED });

    mockFindPin.mockResolvedValue({ ...row, organizationId: "org-2" });
    mockCan.mockReturnValue(true);
    await expect(
      PinDefinerService.authorizeHandleRead(handle, ctx)
    ).rejects.toMatchObject({ status: 404, code: ApiCode.READ_HANDLE_EXPIRED });
  });

  // #796 adversarial F5: the same words as a missing handle.
  it("words a refused pin handle exactly like a missing one", async () => {
    const { HANDLE_EXPIRED_MESSAGE } =
      await import("../../constants/query-handle.constants.js");
    mockFindPin.mockResolvedValue(row);
    mockCan.mockReturnValue(false);
    await expect(
      PinDefinerService.authorizeHandleRead(handle, ctx)
    ).rejects.toMatchObject({ message: HANDLE_EXPIRED_MESSAGE });
  });

  it("refuses neutrally to a reader once the definer is removed", async () => {
    mockFindPin.mockResolvedValue(row);
    mockCan.mockImplementation(canRead);
    mockMembership.mockResolvedValue(undefined);
    await expect(
      PinDefinerService.authorizeHandleRead(handle, ctx)
    ).rejects.toMatchObject({
      status: 422,
      code: ApiCode.PORTAL_RESULT_DATA_UNAVAILABLE,
    });
  });

  it("tells a caller who manages the pin why", async () => {
    mockFindPin.mockResolvedValue(row);
    mockCan.mockReturnValue(true);
    mockMembership.mockResolvedValue(undefined);
    await expect(
      PinDefinerService.authorizeHandleRead(handle, ctx)
    ).rejects.toMatchObject({
      status: 422,
      code: ApiCode.PORTAL_RESULT_DEFINER_ACCESS_LOST,
    });
  });

  it("answers a handle produced as someone other than the pin's definer as expired", async () => {
    mockFindPin.mockResolvedValue(row);
    mockCan.mockImplementation(canRead);
    mockMembership.mockResolvedValue({ id: "ou-1" });
    await expect(
      PinDefinerService.authorizeHandleRead(
        { ...handle, executionKey: "user:someone-else" },
        ctx
      )
    ).rejects.toMatchObject({ status: 404, code: ApiCode.READ_HANDLE_EXPIRED });
  });

  it("answers a stale handle as expired even to a caller who can edit the pin", async () => {
    mockFindPin.mockResolvedValue(row);
    mockCan.mockImplementation(() => true);
    mockMembership.mockResolvedValue({ id: "ou-1" });
    await expect(
      PinDefinerService.authorizeHandleRead(
        { ...handle, executionKey: "viewer:someone-else" },
        ctx
      )
    ).rejects.toMatchObject({ status: 404, code: ApiCode.READ_HANDLE_EXPIRED });
    expect(mockExplain).not.toHaveBeenCalled();
  });

  it("plans the pin's query as the definer, in the pin's org, on every read", async () => {
    mockFindPin.mockResolvedValue(row);
    mockCan.mockImplementation(canRead);
    mockMembership.mockResolvedValue({ id: "ou-1" });
    await PinDefinerService.authorizeHandleRead(handle, ctx);
    expect(mockExplain).toHaveBeenCalledWith({
      sql: PIPELINE.sql,
      stationId: "st-1",
      organizationId: "org-1",
      userId: "sharee",
      principal: { type: "user", userId: "definer-1" },
    });
  });

  it("closes an open handle once the definer loses the view its query reads", async () => {
    mockFindPin.mockResolvedValue(row);
    mockMembership.mockResolvedValue({ id: "ou-1" });
    mockExplain.mockImplementation(staleView);

    mockCan.mockImplementation(canRead);
    await expect(
      PinDefinerService.authorizeHandleRead(handle, ctx)
    ).rejects.toMatchObject({
      status: 422,
      code: ApiCode.PORTAL_RESULT_DATA_UNAVAILABLE,
    });

    mockCan.mockReturnValue(true);
    await expect(
      PinDefinerService.authorizeHandleRead(handle, ctx)
    ).rejects.toMatchObject({
      status: 422,
      code: ApiCode.PORTAL_RESULT_DEFINER_ACCESS_LOST,
    });
  });

  it("any other planning failure propagates as itself", async () => {
    mockFindPin.mockResolvedValue(row);
    mockCan.mockImplementation(canRead);
    mockMembership.mockResolvedValue({ id: "ou-1" });
    mockExplain.mockRejectedValue(
      new ApiError(503, ApiCode.PORTAL_SQL_UNAVAILABLE, "no reader role")
    );
    await expect(
      PinDefinerService.authorizeHandleRead(handle, ctx)
    ).rejects.toMatchObject({ status: 503 });
  });

  it("answers expired for a pin with no stored query", async () => {
    mockFindPin.mockResolvedValue({ ...row, content: { columns: ["c"] } });
    mockCan.mockImplementation(canRead);
    mockMembership.mockResolvedValue({ id: "ou-1" });
    await expect(
      PinDefinerService.authorizeHandleRead(handle, ctx)
    ).rejects.toMatchObject({ status: 404, code: ApiCode.READ_HANDLE_EXPIRED });
    expect(mockExplain).not.toHaveBeenCalled();
  });

  // #1248: a handle serves only the execution that produced it.
  it("refuses a handle once its pin runs as someone else (a group)", async () => {
    mockFindPin.mockResolvedValue({ ...row, ...groupPin() });
    mockCan.mockImplementation(canRead);
    mockFindGroup.mockResolvedValue({
      id: "grp-1",
      organizationId: "org-1",
      name: "Sales",
    });
    await expect(
      PinDefinerService.authorizeHandleRead(handle, ctx)
    ).rejects.toMatchObject({ status: 404, code: ApiCode.READ_HANDLE_EXPIRED });
    await expect(
      PinDefinerService.authorizeHandleRead(
        { ...handle, executionKey: "group:grp-1" },
        ctx
      )
    ).resolves.toBeUndefined();
    expect(mockExplain).toHaveBeenLastCalledWith(
      expect.objectContaining({
        principal: { type: "group", groupId: "grp-1" },
      })
    );
  });

  it("refuses a group pin's handle once the group is deleted", async () => {
    mockFindPin.mockResolvedValue({ ...row, ...groupPin() });
    mockCan.mockReturnValue(true);
    mockFindGroup.mockResolvedValue(undefined);
    await expect(
      PinDefinerService.authorizeHandleRead(
        { ...handle, executionKey: "group:grp-1" },
        ctx
      )
    ).rejects.toMatchObject({
      status: 422,
      code: ApiCode.PORTAL_RESULT_DEFINER_GROUP_DELETED,
    });
  });
});
