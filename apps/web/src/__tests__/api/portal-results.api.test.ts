import { jest, describe, it, expect, beforeEach } from "@jest/globals";

const mockUseAuthQuery = jest.fn();
const mockUseAuthMutation = jest.fn();

jest.unstable_mockModule("../../utils/api.util", () => ({
  WRITE_TIMEOUT_MS: 30_000,
  LONG_WRITE_TIMEOUT_MS: 300_000,
  useAuthQuery: mockUseAuthQuery,
  useAuthMutation: mockUseAuthMutation,
}));

const { portalResults } = await import("../../api/portal-results.api");
const { queryKeys } = await import("../../api/keys");

describe("portal-results.api", () => {
  beforeEach(() => {
    mockUseAuthQuery.mockReset();
    mockUseAuthMutation.mockReset();
  });

  describe("list", () => {
    it("calls correct endpoint with no params", () => {
      portalResults.list();
      expect(mockUseAuthQuery).toHaveBeenCalledWith(
        queryKeys.portalResults.list(undefined),
        "/api/portal-results",
        undefined,
        undefined
      );
    });

    it("calls correct endpoint with stationId filter", () => {
      const params = { stationId: "station-123" };
      portalResults.list(params);
      expect(mockUseAuthQuery).toHaveBeenCalledWith(
        queryKeys.portalResults.list(params),
        "/api/portal-results?stationId=station-123",
        undefined,
        undefined
      );
    });
  });

  describe("pin", () => {
    it("sends POST to /api/portal-results", () => {
      portalResults.pin();
      expect(mockUseAuthMutation).toHaveBeenCalledWith({
        url: "/api/portal-results",
      });
    });
  });

  describe("rename", () => {
    it("sends PATCH to /api/portal-results/:id", () => {
      portalResults.rename("result-123");
      expect(mockUseAuthMutation).toHaveBeenCalledWith(
        expect.objectContaining({
          url: "/api/portal-results/result-123",
          method: "PATCH",
        })
      );
    });
  });

  describe("remove", () => {
    it("sends DELETE and takes the id from the mutation variables (#286)", () => {
      portalResults.remove();

      const calls = mockUseAuthMutation.mock.calls;
      const config = calls[calls.length - 1][0] as {
        url: (vars: { id: string }) => string;
        method: string;
        body: (vars: { id: string }) => unknown;
      };

      expect(config.method).toBe("DELETE");
      // Bound at call time, not hook-creation time: PortalMessage renders
      // many blocks whose pinned ids differ.
      expect(config.url({ id: "result-123" })).toBe(
        "/api/portal-results/result-123"
      );
      expect(config.body({ id: "result-123" })).toBeUndefined();
    });

    it("url-encodes the id", () => {
      portalResults.remove();

      const calls = mockUseAuthMutation.mock.calls;
      const config = calls[calls.length - 1][0] as {
        url: (vars: { id: string }) => string;
      };

      expect(config.url({ id: "a b/c" })).toBe("/api/portal-results/a%20b%2Fc");
    });
  });

  // #688/#711: a 403 on a pin mutation means the caller's access changed
  // under an open page, so the pins re-fetch and their affordances re-render.
  describe("onPermissionDenied", () => {
    type MutationConfig = {
      onPermissionDenied?: { invalidate: (vars: unknown) => unknown[] };
    };
    const lastConfig = () => {
      const calls = mockUseAuthMutation.mock.calls;
      return calls[calls.length - 1][0] as unknown as MutationConfig;
    };

    it.each([
      ["rename", () => portalResults.rename("result-123")],
      ["remove", () => portalResults.remove()],
    ])(
      "%s invalidates portalResults.root on a permission denial",
      (_, call) => {
        call();
        expect(lastConfig().onPermissionDenied?.invalidate(undefined)).toEqual([
          queryKeys.portalResults.root,
        ]);
      }
    );
  });

  // #1248: whose access a pin runs with.
  describe("definer and viewer sources (#1248)", () => {
    const lastMutation = () => {
      const calls = mockUseAuthMutation.mock.calls;
      return calls[calls.length - 1][0] as {
        url: string | ((vars: unknown) => string);
        method?: string;
        body?: (vars: unknown) => unknown;
        onPermissionDenied?: { invalidate: () => unknown[] };
      };
    };

    it("PUTs a definer change, refreshing pins on a refusal", () => {
      portalResults.setDefiner("pin 1");
      const config = lastMutation();
      expect(config.url).toBe("/api/portal-results/pin%201/definer");
      expect(config.method).toBe("PUT");
      expect(config.onPermissionDenied!.invalidate()).toEqual([
        queryKeys.portalResults.root,
      ]);
    });

    it("POSTs a definer preview", () => {
      portalResults.previewDefiner("pin-1");
      const config = lastMutation();
      expect(config.url).toBe("/api/portal-results/pin-1/definer/preview");
      expect(config.method).toBeUndefined();
      expect(config.onPermissionDenied).toBeDefined();
    });

    it("reads the caller's viewer sources and the pin's exposure", () => {
      portalResults.viewerSources("pin-1");
      expect(mockUseAuthQuery).toHaveBeenLastCalledWith(
        queryKeys.portalResults.viewerSources("pin-1"),
        "/api/portal-results/pin-1/viewer-sources",
        undefined,
        undefined
      );
      portalResults.exposure("pin-1");
      expect(mockUseAuthQuery).toHaveBeenLastCalledWith(
        queryKeys.portalResults.exposure("pin-1"),
        "/api/portal-results/pin-1/exposure",
        undefined,
        undefined
      );
    });

    it("PUTs a source choice to its key, sending only the view", () => {
      portalResults.chooseViewerSource("pin-1");
      const config = lastMutation();
      const vars = { key: "all deals", curatedViewId: "v-1" };
      expect((config.url as (v: unknown) => string)(vars)).toBe(
        "/api/portal-results/pin-1/viewer-sources/all%20deals"
      );
      expect(config.method).toBe("PUT");
      expect(config.body!(vars)).toEqual({ curatedViewId: "v-1" });
      expect(config.onPermissionDenied).toBeDefined();
    });

    it("keeps every pin query under root, so one invalidation refreshes data", () => {
      const root = queryKeys.portalResults.root;
      for (const key of [
        queryKeys.portalResults.data("p"),
        queryKeys.portalResults.viewerSources("p"),
        queryKeys.portalResults.exposure("p"),
      ]) {
        expect(key.slice(0, root.length)).toEqual([...root]);
      }
    });
  });
});
