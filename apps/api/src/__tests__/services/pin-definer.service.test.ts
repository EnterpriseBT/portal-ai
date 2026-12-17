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
const mockCan = jest.fn<(action: string, object: unknown) => boolean>();

jest.unstable_mockModule("../../services/db.service.js", () => ({
  DbService: {
    repository: {
      organizationUsers: { findByOrganizationAndUser: mockMembership },
      users: { findMany: mockUsersFindMany },
      portalResults: { findById: mockFindPin },
    },
  },
}));

jest.unstable_mockModule("../../services/permission.service.js", () => ({
  PermissionService: {
    loadSet: async () => ({ can: mockCan }),
  },
}));

const mockExplain = jest.fn<(params: unknown) => Promise<unknown>>();
jest.unstable_mockModule("../../services/portal-sql.service.js", () => ({
  userPrincipal: (userId: string) => ({ type: "user", userId }),
  sessionExecutionKey: (p: {
    type: string;
    userId?: string;
    groupId?: string;
  }) => `${p.type}:${p.userId ?? p.groupId}`,
  PortalSqlService: { explainSqlQuery: mockExplain },
}));

const { PinDefinerService, DefinerAccessLostError } =
  await import("../../services/pin-definer.service.js");
const { ApiError } = await import("../../services/http.service.js");
const { STALE_REFERENCE } =
  await import("../../services/portal-sql-validation.util.js");

function pin(
  over: Partial<{
    id: string;
    definerPrincipalType: "user" | "role";
    definerPrincipalId: string;
  }> = {}
) {
  return {
    id: "pin-1",
    organizationId: "org-1",
    definerPrincipalType: "user" as const,
    definerPrincipalId: "definer-1",
    ...over,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe("PinDefinerService.assertDefinerActive (#640)", () => {
  it("returns the definer when they are an active member of the pin's org", async () => {
    mockMembership.mockResolvedValue({ id: "ou-1" });
    await expect(PinDefinerService.assertDefinerActive(pin())).resolves.toEqual(
      { userId: "definer-1" }
    );
    expect(mockMembership).toHaveBeenCalledWith("org-1", "definer-1");
  });

  it("throws DefinerAccessLostError when the definer has no membership", async () => {
    mockMembership.mockResolvedValue(undefined);
    await expect(
      PinDefinerService.assertDefinerActive(pin())
    ).rejects.toBeInstanceOf(DefinerAccessLostError);
  });

  it("refuses a role definer as an invariant, without a lookup", async () => {
    await expect(
      PinDefinerService.assertDefinerActive(
        pin({ definerPrincipalType: "role" })
      )
    ).rejects.toMatchObject({
      status: 500,
      code: ApiCode.PORTAL_RESULT_DEFINER_UNSUPPORTED,
    });
    expect(mockMembership).not.toHaveBeenCalled();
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
    expect(out.get("p1")!.definer).toEqual({ id: "a", displayName: "Ada" });
    expect(out.get("p2")!.definer.displayName).toBe("bo@x.io");
    expect(out.get("p3")!.definer.displayName).toBe("gone");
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

  it("skips the query for an empty page", async () => {
    const out = await PinDefinerService.describeMany([], "viewer");
    expect(out.size).toBe(0);
    expect(mockUsersFindMany).not.toHaveBeenCalled();
  });
});

describe("PinDefinerService.authorizeHandleRead (#640)", () => {
  const ctx = { userId: "sharee", organizationId: "org-1", roles: [] };
  const handle = { portalResultId: "pin-1", userId: "definer-1" };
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

  it("refuses a handle produced as someone other than the pin's definer", async () => {
    mockFindPin.mockResolvedValue(row);
    mockCan.mockImplementation(canRead);
    mockMembership.mockResolvedValue({ id: "ou-1" });
    await expect(
      PinDefinerService.authorizeHandleRead(
        { ...handle, userId: "someone-else" },
        ctx
      )
    ).rejects.toMatchObject({ status: 422 });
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
      userId: "definer-1",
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
});
