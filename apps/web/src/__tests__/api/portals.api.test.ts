import { jest, describe, it, expect, beforeEach } from "@jest/globals";

const mockUseAuthQuery = jest.fn();
const mockUseAuthMutation = jest.fn();

jest.unstable_mockModule("../../utils/api.util", () => ({
  WRITE_TIMEOUT_MS: 30_000,
  LONG_WRITE_TIMEOUT_MS: 300_000,
  useAuthQuery: mockUseAuthQuery,
  useAuthMutation: mockUseAuthMutation,
}));

const { portals } = await import("../../api/portals.api");
const { queryKeys } = await import("../../api/keys");

describe("portals.api", () => {
  beforeEach(() => {
    mockUseAuthQuery.mockReset();
    mockUseAuthMutation.mockReset();
  });

  describe("list", () => {
    it("calls correct endpoint with no params", () => {
      portals.list();
      expect(mockUseAuthQuery).toHaveBeenCalledWith(
        queryKeys.portals.list(undefined),
        "/api/portals",
        undefined,
        undefined
      );
    });

    it("calls correct endpoint with stationId param", () => {
      const params = {
        limit: 20,
        offset: 0,
        sortBy: "created" as const,
        sortOrder: "asc" as const,
        stationId: "station-123",
      };
      portals.list(params);
      expect(mockUseAuthQuery).toHaveBeenCalledWith(
        queryKeys.portals.list(params),
        "/api/portals?limit=20&offset=0&sortBy=created&sortOrder=asc&stationId=station-123",
        undefined,
        undefined
      );
    });
  });

  describe("get", () => {
    it("calls correct endpoint by id", () => {
      portals.get("portal-123");
      expect(mockUseAuthQuery).toHaveBeenCalledWith(
        queryKeys.portals.get("portal-123"),
        "/api/portals/portal-123",
        undefined,
        undefined
      );
    });
  });

  describe("create", () => {
    // #1080: a 404 STATION_NOT_FOUND (the station deleted under a stale
    // favorite card) refreshes the station lists, so the card drops out.
    it("sends POST to /api/portals, refreshing portals and stations on a refusal", () => {
      portals.create();
      expect(mockUseAuthMutation).toHaveBeenCalledWith({
        url: "/api/portals",
        body: expect.any(Function),
        onPermissionDenied: { invalidate: expect.any(Function) },
      });
      const config = mockUseAuthMutation.mock.calls[0][0] as {
        onPermissionDenied: { invalidate: () => unknown };
      };
      expect(config.onPermissionDenied.invalidate()).toEqual([
        queryKeys.portals.root,
        queryKeys.stations.root,
      ]);
    });
  });

  describe("sendMessage", () => {
    it("sends POST with message to portal messages endpoint", () => {
      portals.sendMessage("portal-123");
      expect(mockUseAuthMutation).toHaveBeenCalledWith({
        url: "/api/portals/portal-123/messages",
        body: expect.any(Function),
        onPermissionDenied: { invalidate: expect.any(Function) },
      });
    });
  });

  // #1407: every turn carries the sender's browser zone, so the agent
  // states their times in it.
  describe("a turn's time zone", () => {
    const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const bodyOf = (call: () => unknown, vars: Record<string, unknown>) => {
      call();
      const config = mockUseAuthMutation.mock.calls[0][0] as {
        body: (v: Record<string, unknown>) => unknown;
      };
      return config.body(vars);
    };

    it("create sends it with the station and first message", () => {
      expect(
        bodyOf(() => portals.create(), {
          stationId: "st-1",
          initialMessage: "Hi",
        })
      ).toEqual({
        stationId: "st-1",
        initialMessage: "Hi",
        timeZone: browserZone,
      });
    });

    it("sendMessage sends it with the message", () => {
      expect(
        bodyOf(() => portals.sendMessage("portal-123"), { message: "Hi" })
      ).toEqual({ message: "Hi", timeZone: browserZone });
    });

    it("sendMessageTo sends it, but not the portal id", () => {
      expect(
        bodyOf(() => portals.sendMessageTo(), {
          portalId: "portal-123",
          message: "Hi",
        })
      ).toEqual({ message: "Hi", timeZone: browserZone });
    });
  });

  describe("rename", () => {
    it("sends PATCH to portal endpoint", () => {
      portals.rename("portal-123");
      expect(mockUseAuthMutation).toHaveBeenCalledWith(
        expect.objectContaining({
          url: "/api/portals/portal-123",
          method: "PATCH",
        })
      );
    });
  });

  describe("remove", () => {
    it("sends DELETE to portal endpoint", () => {
      portals.remove("portal-123");
      expect(mockUseAuthMutation).toHaveBeenCalledWith(
        expect.objectContaining({
          url: "/api/portals/portal-123",
          method: "DELETE",
        })
      );
    });
  });

  // #690: a 403 means the caller's capabilities changed; refetch them.
  it.each([
    ["rename", () => portals.rename("portal-123")],
    ["remove", () => portals.remove("portal-123")],
  ])("%s invalidates portals.root on a permission denial", (_, call) => {
    call();
    const config = mockUseAuthMutation.mock.calls[0][0] as {
      onPermissionDenied?: { invalidate: (v: unknown) => unknown[] };
    };
    expect(config.onPermissionDenied?.invalidate(undefined)).toEqual([
      queryKeys.portals.root,
    ]);
  });

  describe("resetMessages", () => {
    it("sends DELETE to portal messages endpoint", () => {
      portals.resetMessages("portal-123");
      expect(mockUseAuthMutation).toHaveBeenCalledWith({
        url: "/api/portals/portal-123/messages",
        method: "DELETE",
        onPermissionDenied: { invalidate: expect.any(Function) },
      });
    });
  });

  describe("touch", () => {
    it("sends PATCH to portal endpoint", () => {
      portals.touch("portal-123");
      expect(mockUseAuthMutation).toHaveBeenCalledWith({
        url: "/api/portals/portal-123",
        method: "PATCH",
        onPermissionDenied: { invalidate: expect.any(Function) },
      });
    });
  });
});
