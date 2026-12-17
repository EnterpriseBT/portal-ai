import { jest, describe, it, expect, beforeEach } from "@jest/globals";

const mockUseAuthQuery = jest.fn();
const mockUseAuthMutation = jest.fn();
const mockUseAuthFetch = jest.fn();

jest.unstable_mockModule("../../utils/api.util", () => ({
  WRITE_TIMEOUT_MS: 30_000,
  LONG_WRITE_TIMEOUT_MS: 300_000,
  useAuthQuery: mockUseAuthQuery,
  useAuthMutation: mockUseAuthMutation,
  useAuthFetch: mockUseAuthFetch,
}));

const { grants } = await import("../../api/grants.api");

describe("grants.api", () => {
  beforeEach(() => {
    mockUseAuthMutation.mockReset();
  });

  // #845: the Share dialog searches per keystroke, never frontloading a list.
  it("grantees is an imperative GET of /api/grants/grantees with q", () => {
    grants.grantees();
    const config = mockUseAuthMutation.mock.calls[0][0] as {
      url: (v: { q: string }) => string;
      method: string;
      body: () => unknown;
    };
    expect(config.method).toBe("GET");
    expect(config.body()).toBeUndefined();
    expect(config.url({ q: "fin ops" })).toBe("/api/grants/grantees?q=fin+ops");
    expect(config.url({ q: "" })).toBe("/api/grants/grantees");
  });

  // #845 adversarial: revoking a share whose group was deleted 404s; the
  // share lists refetch so the dead row leaves the dialog.
  it("revoke refetches every share list when refused", () => {
    grants.revoke();
    const config = mockUseAuthMutation.mock.calls[0][0] as {
      onPermissionDenied: { invalidate: (v: { id: string }) => unknown[] };
    };
    expect(config.onPermissionDenied.invalidate({ id: "gr-1" })).toEqual([
      ["grants"],
    ]);
  });
});
