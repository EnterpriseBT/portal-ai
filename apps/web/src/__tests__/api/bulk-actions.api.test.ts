import { jest, describe, it, expect, beforeEach } from "@jest/globals";

const mockUseAuthMutation = jest.fn();

jest.unstable_mockModule("../../utils/api.util", () => ({
  WRITE_TIMEOUT_MS: 30_000,
  LONG_WRITE_TIMEOUT_MS: 300_000,
  useAuthQuery: jest.fn(),
  useAuthMutation: mockUseAuthMutation,
  useAuthFetch: jest.fn(),
}));

const { bulkActions } = await import("../../api/bulk-actions.api");

type Config = {
  url: string;
  method: string;
  onPermissionDenied: { invalidate: (v: unknown) => unknown[] };
};

describe("bulk-actions.api (#1304)", () => {
  beforeEach(() => {
    mockUseAuthMutation.mockReset();
  });

  it("start POSTs /api/bulk-actions", () => {
    bulkActions.start();
    const config = mockUseAuthMutation.mock.calls[0][0] as Config;
    expect(config).toMatchObject({ url: "/api/bulk-actions", method: "POST" });
  });

  it("a refusal refetches the rows of the target it named", () => {
    bulkActions.start();
    const { onPermissionDenied } = mockUseAuthMutation.mock
      .calls[0][0] as Config;
    expect(
      onPermissionDenied.invalidate({
        target: { kind: "entity_record", connectorEntityId: "e1" },
      })
    ).toEqual([["entityRecords"], ["connectorEntities"]]);
    expect(
      onPermissionDenied.invalidate({ target: { kind: "member" } })
    ).toEqual([["members"], ["invitations"]]);
  });
});
